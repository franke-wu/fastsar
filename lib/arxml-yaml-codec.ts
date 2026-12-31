import * as yaml from 'js-yaml'

/**
 * arxml2yaml.ts
 *
 * 参考 arxml-element-parser.ts 的命名规则，提供 ARXML <-> YAML 的双向转换。
 *
 * 正向 (arxml2yaml) 规则：
 *   1. 仅做命名规则转换：ARXML 的连字符大写名称 -> 驼峰名称（SHORT-NAME -> ShortName）。
 *   2. 保留 ArElement 属性功能：以 YAML tag 形式挂在对应 shortname 后面
 *      例如：myModesClone: !ModeDeclarationGroup
 *   3. 忽略 ADMIN-DATA、ANNOTATIONS、LONG-NAME、DESC 数据，以及 xmlns / UUID / ?xml 等命名空间属性。
 *   4. 属性仅处理 DEST：以 & 锚点形式放在对应路径前面，空格分隔，不显示 DEST 字样
 *      例如：InitialModeRef: &ModeDeclaration /PKG_Modes/myModesClone/INIT
 *      其余属性（@_ 前缀）一律忽略；被过滤后只剩文本的元素降级为标量，YAML 中不出现 #text 键。
 *
 * 反向 (yaml2arxml) 规则：
 *   解析上述 YAML，还原为 fast-xml-parser 风格的 ARXML JSON 对象。
 *
 * 使用注意：fast-xml-parser 需配置 { ignoreAttributes: false, attributeNamePrefix: '@_' }，
 * 否则 DEST 属性会在解析阶段被丢弃，无法生成 &Anchor。
 */

// 中间对象使用的标记键，最终不会出现在 YAML 文本中
const TAG_KEY = '__ArElementTag'
const ANCHOR_KEY = '__ArAnchor'
const VALUE_KEY = '__ArValue'
const VERSION_KEY = '__ArAutosarVersion'

const SKIP_ATTRIBUTES = ['@_xmlns', '@_xmlns:xsi', '@_UUID', '?xml']
const SKIP_KEYS = ['ADMIN-DATA', 'AdminData', 'ANNOTATIONS', 'Annotations', 'LONG-NAME', 'DESC', 'LongName', 'Desc']

/** 仅保留 DEST 属性，其余 ARXML 属性（@_ 前缀）一律忽略 */
function isSkippedAttribute(key: string): boolean {
  if (key.charAt(0) === '@' && key.charAt(1) === '_') return key !== '@_DEST'
  return SKIP_ATTRIBUTES.indexOf(key) >= 0
}

/** 将连字符分隔的 ARXML 名称转换为驼峰名称（与参考脚本一致） */
function convertToCamelCase(str: string): string {
  const parts = String(str).toLowerCase().split('-')
  return parts.map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join('')
}

/** 驼峰名称还原为 ARXML 的大写连字符名称 */
function convertToHyphenUpperCase(str: string): string {
  return String(str)
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1-$2')
    .toUpperCase()
}

function isMarkerKey(key: string): boolean {
  return key === TAG_KEY || key === ANCHOR_KEY || key === VALUE_KEY || key === VERSION_KEY
}

/** 从 xsi:schemaLocation 中提取版本号，连字符替换为点号 */
function extractAndConvertVersion(inputStr: string): string {
  const match = String(inputStr).match(/(\d+-\d+-\d+)\.xsd/)
  return match && match[1] ? match[1].replace(/-/g, '.') : ''
}

/* ------------------------------------------------------------------ */
/* 正向转换                                                             */
/* ------------------------------------------------------------------ */

/** 命名规则处理：跳过无关属性，其余键统一驼峰化 */
function normalizeNames(obj: any): any {
  if (typeof obj !== 'object' || obj === null) return obj
  if (Array.isArray(obj)) return obj.map(normalizeNames)

  const newObj: Record<string, any> = {}
  for (const key of Object.keys(obj)) {
    if (SKIP_KEYS.indexOf(key) >= 0) continue

    // 版本号来自命名空间属性，须先于属性过滤提取
    if (key === '@_xsi:schemaLocation') {
      newObj['AUTOSAR'] = extractAndConvertVersion(obj[key])
      continue
    }
    if (isSkippedAttribute(key)) continue

    // DEST 与 #text 需要成对处理，此处保留原键名
    if (key === '@_DEST' || key === '#text') {
      newObj[key] = obj[key]
      continue
    }

    newObj[convertToCamelCase(key)] = normalizeNames(obj[key])
  }

  // 属性被过滤后仅剩文本的元素降级为标量，避免 YAML 中出现 #text 键
  if (newObj['#text'] !== undefined && newObj['@_DEST'] === undefined) {
    const text = newObj['#text']
    const rest = Object.keys(newObj).filter((key) => key !== '#text')
    if (rest.length === 0) return text
    // 混合内容（文本与子元素并存）在 AUTOSAR Schema 中不存在，实测为 0 例；
    // 此处兜底为 TextContent 键以保留文本，避免静默丢数据
    delete newObj['#text']
    if (newObj.TextContent === undefined) newObj.TextContent = text
  }

  return newObj
}

/** 将仅含 DEST 属性的引用对象转换为锚点标记 */
function convertDestRefs(obj: any): any {
  if (Array.isArray(obj)) return obj.map(convertDestRefs)
  if (!obj || typeof obj !== 'object') return obj

  if (obj['@_DEST'] !== undefined) {
    const ref: Record<string, any> = {}
    ref[ANCHOR_KEY] = convertToCamelCase(String(obj['@_DEST']))
    ref[VALUE_KEY] = obj['#text'] === undefined ? '' : obj['#text']
    return ref
  }

  for (const key of Object.keys(obj)) {
    obj[key] = convertDestRefs(obj[key])
  }
  return obj
}

/**
 * 输出前兜底清理：YAML 中不出现任何 @_ 属性与 #text 键。
 * 正常路径已在上游过滤，此处作为最后一道保证，避免新增分支把键泄漏到文本。
 */
function sanitizeOutput(obj: any): any {
  if (Array.isArray(obj)) return obj.map(sanitizeOutput)
  if (!obj || typeof obj !== 'object') return obj
  // 锚点标记对象原样保留，交给 applyMarkers 折叠为 &Tag 路径
  if (obj[ANCHOR_KEY] !== undefined) return obj

  const result: Record<string, any> = {}
  let text: any
  let hasText = false

  Object.keys(obj).forEach((key) => {
    if (key.charAt(0) === '@' && key.charAt(1) === '_') return
    if (key === '?xml') return
    if (key === '#text') {
      text = obj[key]
      hasText = true
      return
    }
    result[key] = sanitizeOutput(obj[key])
  })

  if (hasText) {
    if (Object.keys(result).length === 0) return text
    if (result.TextContent === undefined) result.TextContent = text
  }
  return result
}

/** 给带 shortname 的元素加上 ArElement tag 标记 */
function makeTagged(typeName: string, body: any): any {
  const result: Record<string, any> = {}
  // typeName 已在 normalizeNames 中驼峰化，此处直接使用
  result[TAG_KEY] = typeName
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    Object.keys(body).forEach((key) => {
      result[key] = body[key]
    })
  }
  return result
}

/** Elements 下的元素：以 shortname 为键，元素类型以 tag 形式附着 */
function convertArElementsToKey(tmpObj: any): any {
  const parentObj: Record<string, any> = {}
  if (!tmpObj || typeof tmpObj !== 'object') return tmpObj

  Object.keys(tmpObj).forEach((key) => {
    const value = tmpObj[key]

    if (Array.isArray(value)) {
      let hasShortName = false
      const plainItems: any[] = []
      value.forEach((element: any) => {
        if (element && typeof element === 'object' && typeof element.ShortName === 'string') {
          hasShortName = true
          const shortName = element.ShortName
          const child: Record<string, any> = {}
          Object.keys(element).forEach((k) => {
            if (k !== 'ShortName') child[k] = element[k]
          })
          parentObj[shortName] = makeTagged(key, convertArElementsToKey(child))
        } else {
          plainItems.push(convertArElementsToKey(element))
        }
      })
      if (!hasShortName) parentObj[key] = plainItems
      return
    }

    if (value && typeof value === 'object' && typeof value.ShortName === 'string') {
      const child: Record<string, any> = {}
      Object.keys(value).forEach((k) => {
        if (k !== 'ShortName') child[k] = value[k]
      })
      parentObj[value.ShortName] = makeTagged(key, convertArElementsToKey(child))
      return
    }

    parentObj[key] = value && typeof value === 'object' ? convertArElementsToKey(value) : value
  })

  return parentObj
}

/** AR-PACKAGE 以 shortname 为键，其 Elements 交给 convertArElementsToKey */
function convertArPackagesToKey(obj: any): any {
  if (!obj || !obj.ArPackage) return obj

  const result: Record<string, any> = {}
  const packages = Array.isArray(obj.ArPackage) ? obj.ArPackage : [obj.ArPackage]
  packages.forEach((pkg: any) => {
    if (!pkg || typeof pkg.ShortName !== 'string') return

    const container: Record<string, any> = {}
    if (pkg.Elements) {
      Object.assign(container, convertArElementsToKey(pkg.Elements))
    }
    Object.keys(pkg).forEach((key) => {
      if (key === 'ShortName' || key === 'Elements' || key === 'ArPackages') return
      container[key] = pkg[key]
    })
    if (pkg.ArPackages) {
      Object.assign(container, convertArPackagesToKey(pkg.ArPackages))
    }
    result[pkg.ShortName] = container
  })
  return result
}

function isMarkerNodeKey(node: any, name: string): boolean {
  return !!node && node.kind === 'scalar' && node.value === name
}

/** 在 js-yaml AST 上把中间标记转成 tag / anchor，并移除标记键 */
function applyMarkers(node: any): void {
  if (!node || typeof node !== 'object') return

  if (node.kind === 'mapping') {
    const items: any[] = node.items || []
    const tagItem = items.find((pair) => isMarkerNodeKey(pair.key, TAG_KEY))
    const anchorItem = items.find((pair) => isMarkerNodeKey(pair.key, ANCHOR_KEY))
    const valueItem = items.find((pair) => isMarkerNodeKey(pair.key, VALUE_KEY))
    const versionItem = items.find((pair) => isMarkerNodeKey(pair.key, VERSION_KEY))

    // DEST 引用：折叠成带 anchor 的标量节点，输出形如 &ModeDeclaration /path
    if (anchorItem && valueItem) {
      node.kind = 'scalar'
      node.tag = valueItem.value.tag || 'tag:yaml.org,2002:str'
      node.value = valueItem.value.value
      node.anchor = String(anchorItem.value.value)
      node.tagged = false
      delete node.items
      return
    }

    let rest = items
    if (versionItem) {
      rest = rest.filter((pair) => pair !== versionItem)
    }

    if (tagItem) {
      const tagName = String(tagItem.value.value)
      rest = rest.filter((pair) => pair !== tagItem)

      if (rest.length === 0) {
        // 空元素：输出 !ModeDeclaration，不额外输出 {}
        node.kind = 'scalar'
        node.tag = '!' + tagName
        node.value = ''
        node.tagged = true
        delete node.items
      } else {
        node.items = rest
        node.tag = '!' + tagName
        node.tagged = true
        rest.forEach((pair) => applyMarkers(pair.value))
      }
      return
    }

    node.items = rest
    rest.forEach((pair) => applyMarkers(pair.value))
    return
  }

  if (node.kind === 'sequence') {
    ;(node.items || []).forEach((item: any) => applyMarkers(item))
  }
}

function dumpWithMarkers(obj: any, autosarVersion?: string): string {
  const text = yaml.dump(obj, {
    schema: yaml.CORE_SCHEMA,
    indent: 2,
    lineWidth: -1,
    noRefs: true,
    transform: (documents: any[]) => {
      documents.forEach((doc) => {
        if (doc.contents) applyMarkers(doc.contents)
      })
    },
  })
  // 版本号以注释形式保留，既不干扰 YAML 数据，又可供 yaml2arxml 还原 schemaLocation
  return autosarVersion ? `# AUTOSAR: ${autosarVersion}\n${text}` : text
}

/** ARXML 解析对象 -> YAML 文本 */
export function arxml2yaml(obj: any): string {
  const normalized = normalizeNames(obj)

  let autosarVersion = ''
  if (normalized.Autosar && typeof normalized.Autosar.AUTOSAR === 'string') {
    autosarVersion = normalized.Autosar.AUTOSAR
    delete normalized.Autosar.AUTOSAR
  }

  let top: any
  if (normalized.Autosar && normalized.Autosar.ArPackages) {
    top = convertArPackagesToKey(normalized.Autosar.ArPackages)
  } else {
    top = convertArElementsToKey(normalized)
  }

  top = convertDestRefs(top)
  top = sanitizeOutput(top)

  return dumpWithMarkers(top, autosarVersion)
}

/* ------------------------------------------------------------------ */
/* 反向转换                                                             */
/* ------------------------------------------------------------------ */

const EVENT_DOCUMENT = yaml.EVENT_DOCUMENT
const EVENT_MAPPING = yaml.EVENT_MAPPING
const EVENT_SEQUENCE = yaml.EVENT_SEQUENCE
const EVENT_SCALAR = yaml.EVENT_SCALAR
const EVENT_ALIAS = yaml.EVENT_ALIAS
const EVENT_POP = yaml.EVENT_POP

function stripBang(tag: string): string {
  let result = String(tag || '')
  if (result.charAt(0) === '!') result = result.slice(1)
  if (result.charAt(0) === '<' && result.charAt(result.length - 1) === '>') {
    result = result.slice(1, -1)
  }
  return result
}

function loadScalar(raw: string, style?: number): any {
  // 引号标量的事件原文已解码，直接返回，避免把 "Note: xxx" 误解析成映射
  // 需先于空串判断，否则显式的 '' 会被误判为 null
  if (style === yaml.SCALAR_STYLE_SINGLE_QUOTED || style === yaml.SCALAR_STYLE_DOUBLE_QUOTED) {
    return raw
  }
  if (raw === '') return null

  // 块标量（Desc/L2 等长文本）的原文带有块缩进，需要保持块样式重新解析
  if (style === yaml.SCALAR_STYLE_LITERAL_BLOCK || style === yaml.SCALAR_STYLE_FOLDED_BLOCK) {
    const marker = style === yaml.SCALAR_STYLE_LITERAL_BLOCK ? '|' : '>'
    const lines = raw.replace(/\n$/, '').split('\n').map((line) => (line.length ? '  ' + line : ''))
    const synthetic = `v: ${marker}-\n${lines.join('\n')}\n`
    try {
      return (yaml.load(synthetic, { schema: yaml.CORE_SCHEMA }) as any).v
    } catch (_e) {
      return raw
    }
  }

  try {
    return yaml.load(raw, { schema: yaml.CORE_SCHEMA })
  } catch (_e) {
    return raw
  }
}

/** 使用事件流解析 YAML，保留 tag 与 anchor 信息 */
function parseYamlEvents(text: string): any {
  const events: any[] = yaml.parseEvents(text, {}) as any[]
  let pos = 0

  function slice(start: number, end: number): string {
    if (typeof start !== 'number' || start < 0 || typeof end !== 'number' || end < 0) return ''
    return text.slice(start, end)
  }

  function parseNode(): any {
    const ev = events[pos++]
    if (!ev) return null

    if (ev.type === EVENT_SCALAR) {
      return {
        kind: 'scalar',
        value: loadScalar(slice(ev.valueStart, ev.valueEnd), ev.style),
        anchor: slice(ev.anchorStart, ev.anchorEnd),
        tagName: slice(ev.tagStart, ev.tagEnd),
      }
    }

    if (ev.type === EVENT_MAPPING) {
      const pairs: Array<[any, any]> = []
      while (pos < events.length && events[pos].type !== EVENT_POP) {
        const key = parseNode()
        const value = parseNode()
        pairs.push([key, value])
      }
      if (pos < events.length) pos++
      return {
        kind: 'mapping',
        pairs,
        anchor: slice(ev.anchorStart, ev.anchorEnd),
        tagName: slice(ev.tagStart, ev.tagEnd),
      }
    }

    if (ev.type === EVENT_SEQUENCE) {
      const items: any[] = []
      while (pos < events.length && events[pos].type !== EVENT_POP) {
        items.push(parseNode())
      }
      if (pos < events.length) pos++
      return {
        kind: 'sequence',
        items,
        anchor: slice(ev.anchorStart, ev.anchorEnd),
        tagName: slice(ev.tagStart, ev.tagEnd),
      }
    }

    if (ev.type === EVENT_ALIAS) {
      return { kind: 'alias', anchor: slice(ev.anchorStart, ev.anchorEnd) }
    }

    return null
  }

  if (events.length > 0 && events[0].type === EVENT_DOCUMENT) pos = 1
  return parseNode()
}

/** 事件树 -> 带标记的中间对象 */
function toIntermediate(node: any): any {
  if (!node) return null

  if (node.kind === 'alias') return null

  if (node.kind === 'scalar') {
    if (node.anchor) {
      const ref: Record<string, any> = {}
      ref[ANCHOR_KEY] = stripBang(node.anchor)
      ref[VALUE_KEY] = node.value
      return ref
    }
    if (node.tagName) {
      const tagged: Record<string, any> = {}
      tagged[TAG_KEY] = stripBang(node.tagName)
      return tagged
    }
    return node.value
  }

  if (node.kind === 'sequence') {
    return node.items.map((item: any) => toIntermediate(item))
  }

  if (node.kind === 'mapping') {
    const result: Record<string, any> = {}
    node.pairs.forEach(([keyNode, valueNode]: [any, any]) => {
      const key = keyNode && keyNode.kind === 'scalar' ? keyNode.value : String(toIntermediate(keyNode))
      result[String(key)] = toIntermediate(valueNode)
    })
    if (node.tagName) result[TAG_KEY] = stripBang(node.tagName)
    return result
  }

  return null
}

function convertKeyToArxml(key: string): string {
  if (key === 'AUTOSAR') return 'AUTOSAR'
  return convertToHyphenUpperCase(key)
}

function pushElement(container: Record<string, any>, typeName: string, element: any): void {
  if (container[typeName] === undefined) {
    container[typeName] = element
  } else if (Array.isArray(container[typeName])) {
    container[typeName].push(element)
  } else {
    container[typeName] = [container[typeName], element]
  }
}

function pushEntries(entries: Array<[string, any]>, key: string, value: any): void {
  const found = entries.find((entry) => entry[0] === key)
  if (!found) {
    entries.push([key, value])
  } else if (Array.isArray(found[1])) {
    found[1].push(value)
  } else {
    found[1] = [found[1], value]
  }
}

/** 将带 tag 的对象内容转换为 ARXML 元素（可选 SHORT-NAME） */
function buildTaggedElement(item: Record<string, any>, shortName?: string): Record<string, any> {
  const element: Record<string, any> = {}
  if (shortName !== undefined) element['SHORT-NAME'] = shortName
  Object.keys(item).forEach((childKey) => {
    if (childKey === TAG_KEY || isMarkerKey(childKey)) return
    convertNode(childKey, item[childKey]).forEach(([k, v]) => pushElement(element, k, v))
  })
  return element
}

/**
 * 将一个 (key, value) 对转换为若干 ARXML 条目。
 * 带 tag 的值会还原成 <ELEMENT-TYPE><SHORT-NAME>key</SHORT-NAME>...</ELEMENT-TYPE>，
 * 因此即使嵌套在其他带 tag 的元素内部也不会丢失类型信息。
 */
function convertNode(key: string, value: any): Array<[string, any]> {
  const arKey = convertKeyToArxml(key)

  // DEST 引用还原
  if (value && typeof value === 'object' && !Array.isArray(value) && value[ANCHOR_KEY] !== undefined) {
    return [
      [
        arKey,
        {
          '@_DEST': convertToHyphenUpperCase(String(value[ANCHOR_KEY])),
          '#text': value[VALUE_KEY],
        },
      ],
    ]
  }

  // 带 tag 的 ArElement：key 作为 shortname，tag 作为元素类型
  if (value && typeof value === 'object' && !Array.isArray(value) && value[TAG_KEY] !== undefined) {
    const typeName = convertToHyphenUpperCase(String(value[TAG_KEY]))
    return [[typeName, buildTaggedElement(value, key)]]
  }

  // 数组：逐项转换并合并同名元素
  if (Array.isArray(value)) {
    const isTaggedItem = (item: any) =>
      item && typeof item === 'object' && !Array.isArray(item) && item[TAG_KEY] !== undefined
    // 带 tag 的数组项（如 RequiredComSpecs: - !NonqueuedReceiverComSpec）：
    // 外层 key 是包装属性元素（REQUIRED-COM-SPECS），tag 是内部多态子元素类型，
    // 子元素不带 SHORT-NAME。
    if (value.some(isTaggedItem)) {
      const wrapper: Record<string, any> = {}
      value.forEach((item) => {
        if (isTaggedItem(item)) {
          const typeName = convertToHyphenUpperCase(String(item[TAG_KEY]))
          pushElement(wrapper, typeName, buildTaggedElement(item))
        } else if (item && typeof item === 'object' && !Array.isArray(item)) {
          convertNode(key, item).forEach(([k, v]) => pushElement(wrapper, k, v))
        } else if (item !== null && item !== undefined) {
          pushElement(wrapper, arKey, item)
        }
      })
      return [[arKey, wrapper]]
    }
    const entries: Array<[string, any]> = []
    value.forEach((item) => {
      convertNode(key, item).forEach(([k, v]) => pushEntries(entries, k, v))
    })
    return entries
  }

  // 普通对象：递归转换子键
  if (value && typeof value === 'object') {
    const result: Record<string, any> = {}
    Object.keys(value).forEach((childKey) => {
      if (isMarkerKey(childKey)) return
      convertNode(childKey, value[childKey]).forEach(([k, v]) => pushElement(result, k, v))
    })
    return [[arKey, result]]
  }

  return [[arKey, value]]
}

/**
 * 包节点下的子键是子包还是元素：带 `!Tag` / `&Anchor` 标记的值属于元素，
 * 其余普通 mapping 是嵌套的 AR-PACKAGE（正向转换把它们直接挂在包节点下）。
 */
function isSubPackageValue(value: any): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  return value[TAG_KEY] === undefined
    && value[ANCHOR_KEY] === undefined
    && value[VALUE_KEY] === undefined
    && value[VERSION_KEY] === undefined
}

/** AR-PACKAGE 没有 tag，需按 shortname 显式还原为 AR-PACKAGE/SHORT-NAME/ELEMENTS 结构 */
function fromIntermediatePackages(obj: any): any {
  const result: Record<string, any> = {}
  if (!obj || typeof obj !== 'object') return result

  Object.keys(obj).forEach((key) => {
    if (isMarkerKey(key)) return
    const pkg = obj[key]
    const element: Record<string, any> = { 'SHORT-NAME': key }
    if (pkg && typeof pkg === 'object' && !Array.isArray(pkg)) {
      const elements: Record<string, any> = {}
      const subPackages: Record<string, any> = {}
      Object.keys(pkg).forEach((childKey) => {
        if (isMarkerKey(childKey)) return
        const child = pkg[childKey]
        if (isSubPackageValue(child)) {
          subPackages[childKey] = child
        } else {
          convertNode(childKey, child).forEach(([k, v]) => pushElement(elements, k, v))
        }
      })
      if (Object.keys(elements).length) element['ELEMENTS'] = elements
      if (Object.keys(subPackages).length) {
        element['AR-PACKAGES'] = fromIntermediatePackages(subPackages)
      }
    }
    pushElement(result, 'AR-PACKAGE', element)
  })
  return result
}

/** YAML 文本 -> ARXML 解析对象；也允许直接传入中间对象 */
export function yaml2arxml(input: string | any): any {
  let version = ''
  let intermediate: any = input
  if (typeof input === 'string') {
    const commentMatch = input.match(/^#\s*AUTOSAR:\s*(\S+)\s*$/m)
    if (commentMatch && commentMatch[1]) version = commentMatch[1]
    intermediate = toIntermediate(parseYamlEvents(input))
  }
  if (!version && intermediate && typeof intermediate[VERSION_KEY] === 'string') {
    version = intermediate[VERSION_KEY]
  }

  const autosar: Record<string, any> = {
    '@_xmlns': 'http://autosar.org/schema/r4.0',
    '@_xmlns:xsi': 'http://www.w3.org/2001/XMLSchema-instance',
  }
  if (version) {
    autosar['@_xsi:schemaLocation'] = `http://autosar.org/schema/r4.0 autosar_${version.replace(/\./g, '-')}.xsd`
  }
  autosar['AR-PACKAGES'] = fromIntermediatePackages(intermediate)

  return {
    '?xml': { '@_version': '1.0', '@_encoding': 'UTF-8' },
    AUTOSAR: autosar,
  }
}

function mergeElementRecords(target: Record<string, any>, sourceElements: any): void {
  if (!sourceElements || typeof sourceElements !== 'object') return
  const dst = target['ELEMENTS'] && typeof target['ELEMENTS'] === 'object'
    ? target['ELEMENTS']
    : (target['ELEMENTS'] = {})
  for (const key of Object.keys(sourceElements)) {
    const value = sourceElements[key]
    if (dst[key] === undefined) {
      dst[key] = value
    } else if (Array.isArray(dst[key])) {
      if (Array.isArray(value)) dst[key].push(...value)
      else dst[key].push(value)
    } else if (Array.isArray(value)) {
      dst[key] = [dst[key], ...value]
    } else {
      dst[key] = [dst[key], value]
    }
  }
}

/** 合并两个同名 AR-PACKAGE：递归合并 ELEMENTS 与嵌套 AR-PACKAGES。 */
function mergePackages(target: Record<string, any>, source: Record<string, any>): void {
  mergeElementRecords(target, source['ELEMENTS'])
  const srcRoot = source['AR-PACKAGES']
  if (!srcRoot || typeof srcRoot !== 'object') return
  const raw = srcRoot['AR-PACKAGE']
  const list = Array.isArray(raw) ? raw : raw ? [raw] : []
  if (!list.length) return
  const dstRoot = target['AR-PACKAGES'] && typeof target['AR-PACKAGES'] === 'object'
    ? target['AR-PACKAGES']
    : (target['AR-PACKAGES'] = {})
  const dstList = Array.isArray(dstRoot['AR-PACKAGE'])
    ? dstRoot['AR-PACKAGE']
    : dstRoot['AR-PACKAGE'] ? [dstRoot['AR-PACKAGE']] : []
  for (const pkg of list) {
    if (!pkg || typeof pkg !== 'object') continue
    const name = String(pkg['SHORT-NAME'] ?? '')
    if (!name) continue
    const found = dstList.find((item: any) => item && item['SHORT-NAME'] === name)
    if (found) mergePackages(found, pkg)
    else dstList.push(pkg)
  }
  dstRoot['AR-PACKAGE'] = dstList.length === 1 ? dstList[0] : dstList
}

/** 多个 YAML 文本合并导出为单个 ARXML（同名 AR-PACKAGE 自动合并 ELEMENTS） */
export function yamlFilesToArxml(inputs: string[]): any {
  const packages = new Map<string, any>()
  let version = ''
  for (const text of inputs) {
    if (typeof text !== 'string' || !text.trim()) continue
    const commentMatch = text.match(/^#\s*AUTOSAR:\s*(\S+)\s*$/m)
    if (!version && commentMatch?.[1]) version = commentMatch[1]
    const parsed = yaml2arxml(text)
    const rawPackages = parsed?.['AUTOSAR']?.['AR-PACKAGES']?.['AR-PACKAGE']
    const list = Array.isArray(rawPackages) ? rawPackages : rawPackages ? [rawPackages] : []
    for (const pkg of list) {
      if (!pkg || typeof pkg !== 'object') continue
      const name = String(pkg['SHORT-NAME'] ?? '')
      if (!name) continue
      const existing = packages.get(name)
      if (existing) mergePackages(existing, pkg)
      else packages.set(name, pkg)
    }
  }
  const autosar: Record<string, any> = {
    '@_xmlns': 'http://autosar.org/schema/r4.0',
    '@_xmlns:xsi': 'http://www.w3.org/2001/XMLSchema-instance',
  }
  if (version) {
    autosar['@_xsi:schemaLocation'] = `http://autosar.org/schema/r4.0 autosar_${version.replace(/\./g, '-')}.xsd`
  }
  const mergedPackages = [...packages.values()]
  autosar['AR-PACKAGES'] = mergedPackages.length
    ? { 'AR-PACKAGE': mergedPackages }
    : {}
  return {
    '?xml': { '@_version': '1.0', '@_encoding': 'UTF-8' },
    AUTOSAR: autosar,
  }
}

// 便于沿用现有 demo 的全局调用方式
export const HandleImportArxmls = arxml2yaml
export const HandleExportArxml = yaml2arxml

