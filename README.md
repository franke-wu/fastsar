# Fast SAR

A browser-based AUTOSAR CP configuration toolkit — no installation, no sign-in. ARXML and YAML files are imported, parsed, edited and exported entirely in the browser; configuration data is never uploaded to a server.

* **Live site**: [https://fast-sar-workbench.app.workbuddy.host/](https://fast-sar-workbench.app.workbuddy.host/?sharecode=775JMU2CR5) 
* **Live site**: Not China User  [https://fastsar.vercel.app/](https://fastsar.vercel.app/)

**Supported AUTOSAR versions**: 4.0.3 and 4.4.0 (provided by the Config UI Editor).

> **Scope**: This project is intended strictly for learning AUTOSAR methodology and design concepts; commercial use is prohibited.

## Features

### SWC Editor

A tag-aware editor for AUTOSAR SWC YAML, designed for large cross-referenced descriptions:

- **Multi-file project tree**: create and import YAML, JSON, ARXML or ZIP files, organize them into projects and folders, browse by directory, and rename ShortNames. Imported files are placed into the active project automatically (a project is created when none exists), and re-importing a file with the same name updates it in place.
- **Path objects table**: a docked side panel lists every tagged definition object across all open files with its ShortName, Class and Path. Paths follow AUTOSAR package nesting: package-level keys contribute path segments, while inside a tagged definition only tagged child objects extend the path and plain attributes or aggregate containers remain transparent. Clicking a row jumps directly to the corresponding file and definition line while keeping the panel open. Hovering a reference in the editor shows the target object's syntax-highlighted YAML. Rows can be quickly filtered, columns resized, and the panel width adjusted. Reference aliasing is honored during resolution, hover previews and completion so prototype references can match their corresponding definition class in another interface object. Classes are distinguished by stable colors.
- **Find and replace**: a top-docked custom panel with next / previous / select all navigation, single and replace-all actions, and match-case, regexp and whole-word toggles; matches are highlighted and `Esc` closes the panel.
- **Completion and documentation**: attribute completion for tagged annotations, type completion for class anchors, hover documentation for classes and attributes, and cross-file reference path completion after selecting a class anchor. When a class is not explicitly defined, completion falls back to matching subclass objects through inherited attributes.
- **Reference index and validation**: live counters for resolved, unresolved and external references; renaming a ShortName rewrites reference paths automatically.
- **ARXML round-trip**: bidirectional conversion between YAML and ARXML, plus merging multiple YAML files into a single ARXML export. Export restores nested package and element structures from the YAML hierarchy, and recursively merges same-named packages when combining files.

### Config UI Editor

A visual workbench for ECU component configuration driven by AUTOSAR module schemas:

- **Schema-driven configuration trees**: loads available AUTOSAR versions (4.0.3 and 4.4.0) and module schemas, then renders each component as an editable configuration tree with structured fields, arrays, choices, references and validation. Tree levels are displayed in reverse schema definition order.
- **Numeric and reference handling**: supports hexadecimal and decimal number display, reference selection and configuration validation.
- **`$data` reference resolution**: reference fields resolve dynamically. AUTOSAR XML tag values are matched against objects indexed from the browser-cached SWC Editor workspace and offered as dropdowns with their full paths; ECUC definition paths locate the matching component by module name and collect its configured container instances as options; other absolute paths resolve against the current component's configuration data.
- **AUTOSAR version workspaces**: a fixed version selector is always shown at the top of the left panel, and available versions load automatically on entry. Each version keeps its own configured components, schema data, configuration values, ECUC template and selection, restored instantly when switching back.
- **YAML import and export**: the toolbar provides import, export and clear actions. Export gathers the configuration of every component — using live edits for the selected component and stored data for the rest — fills matching modules from their ECUC templates when available, or outputs component-keyed YAML otherwise. Import accepts ECUC YAML and distributes it to all matching components, or accepts component-keyed YAML and writes it in batch, without requiring a component to be selected first.
- **Local schema service**: schemas are served read-only from the local AUTOSAR library by version and module name, and the library root can be redirected through an environment variable.

## Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Start the development server (port 3002) |
| `npm run build` | Create a production build |
| `npm run start` | Start the production server (port 3000) |
| `npm run type-check` | Run type checking |
| `npm run lint` | Run Next.js lint |

## Author & License

Copyright © franke.wu · e-mail: frankewoo@126.com. MIT License.
