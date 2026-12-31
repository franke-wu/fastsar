import {
  SearchQuery, closeSearchPanel, findNext, findPrevious, getSearchQuery,
  replaceAll, replaceNext, selectMatches, setSearchQuery,
} from '@codemirror/search'
import type { EditorView, Panel, ViewUpdate } from '@codemirror/view'

function createInput(name: string, placeholder: string, value: string): HTMLInputElement {
  const input = document.createElement('input')
  input.type = 'text'
  input.name = name
  input.placeholder = placeholder
  input.value = value
  input.className = 'yaml-search-input'
  input.setAttribute('aria-label', placeholder)
  input.autocomplete = 'off'
  input.spellcheck = false
  return input
}

function createButton(name: string, label: string, title: string, onClick: () => void): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.name = name
  button.textContent = label
  button.title = title
  button.className = 'yaml-search-btn'
  button.addEventListener('click', (event) => {
    event.preventDefault()
    onClick()
  })
  return button
}

function createToggle(name: string, label: string, title: string, checked: boolean): {
  label: HTMLLabelElement
  input: HTMLInputElement
} {
  const wrapper = document.createElement('label')
  wrapper.className = 'yaml-search-toggle'
  wrapper.title = title
  const input = document.createElement('input')
  input.type = 'checkbox'
  input.name = name
  input.checked = checked
  const text = document.createElement('span')
  text.textContent = label
  wrapper.append(input, text)
  return { label: wrapper, input }
}

/**
 * Compact two-row Find & Replace panel pinned at the top of the YAML editor.
 * Row 1: Find field + Next / Prev / All + Close.
 * Row 2: Replace field + Replace / Replace All + search option toggles.
 */
export class YamlSearchPanel implements Panel {
  dom: HTMLElement
  top = true

  private readonly view: EditorView
  private query: SearchQuery
  private readonly searchField: HTMLInputElement
  private readonly replaceField: HTMLInputElement
  private readonly caseField: HTMLInputElement
  private readonly reField: HTMLInputElement
  private readonly wordField: HTMLInputElement

  constructor(view: EditorView) {
    this.view = view
    this.query = getSearchQuery(view.state)

    this.searchField = createInput('search', 'Find in file', this.query.search)
    this.replaceField = createInput('replace', 'Replace with', this.query.replace)

    const caseToggle = createToggle('case', 'Match case', 'Match case', this.query.caseSensitive)
    const reToggle = createToggle('re', 'Regexp', 'Regular expression', this.query.regexp)
    const wordToggle = createToggle('word', 'By word', 'Match whole word', this.query.wholeWord)
    this.caseField = caseToggle.input
    this.reField = reToggle.input
    this.wordField = wordToggle.input
    for (const field of [this.caseField, this.reField, this.wordField]) {
      field.addEventListener('change', () => this.commit())
    }
    for (const field of [this.searchField, this.replaceField]) {
      field.addEventListener('input', () => this.commit())
      field.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          if (field === this.searchField) {
            if (event.shiftKey) findPrevious(this.view)
            else findNext(this.view)
          } else {
            replaceNext(this.view)
          }
        }
      })
    }

    this.dom = document.createElement('div')
    this.dom.className = 'yaml-search'
    this.dom.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        closeSearchPanel(this.view)
        this.view.focus()
      }
    })

    const findRow = document.createElement('div')
    findRow.className = 'yaml-search-row'
    const closeButton = document.createElement('button')
    closeButton.type = 'button'
    closeButton.name = 'close'
    closeButton.className = 'yaml-search-close'
    closeButton.textContent = '×'
    closeButton.title = 'Close (Esc)'
    closeButton.setAttribute('aria-label', 'Close search')
    closeButton.addEventListener('click', (event) => {
      event.preventDefault()
      closeSearchPanel(this.view)
      this.view.focus()
    })
    findRow.append(
      this.searchField,
      createButton('next', 'Next', 'Next match (Enter)', () => findNext(this.view)),
      createButton('prev', 'Prev', 'Previous match (Shift+Enter)', () => findPrevious(this.view)),
      createButton('select', 'All', 'Select all matches', () => selectMatches(this.view)),
      closeButton,
    )

    const replaceRow = document.createElement('div')
    replaceRow.className = 'yaml-search-row'
    replaceRow.append(
      this.replaceField,
      createButton('replace', 'Replace', 'Replace current match (Enter)', () => replaceNext(this.view)),
      createButton('replaceAll', 'Replace All', 'Replace every match', () => replaceAll(this.view)),
      caseToggle.label,
      reToggle.label,
      wordToggle.label,
    )

    this.dom.append(findRow, replaceRow)
  }

  mount(): void {
    this.searchField.focus()
    this.searchField.select()
  }

  update(update: ViewUpdate): void {
    for (const tr of update.transactions) {
      for (const effect of tr.effects) {
        if (effect.is(setSearchQuery) && !effect.value.eq(this.query)) {
          this.setQuery(effect.value)
        }
      }
    }
  }

  private setQuery(query: SearchQuery): void {
    this.query = query
    if (this.searchField.value !== query.search) this.searchField.value = query.search
    if (this.replaceField.value !== query.replace) this.replaceField.value = query.replace
    this.caseField.checked = query.caseSensitive
    this.reField.checked = query.regexp
    this.wordField.checked = query.wholeWord
  }

  private commit(): void {
    const query = new SearchQuery({
      search: this.searchField.value,
      replace: this.replaceField.value,
      caseSensitive: this.caseField.checked,
      regexp: this.reField.checked,
      wholeWord: this.wordField.checked,
    })
    if (!query.eq(this.query)) {
      this.query = query
      this.view.dispatch({ effects: setSearchQuery.of(query) })
    }
  }
}
