<div align="center">

<img src="src/vs/workbench/browser/media/becoder-icon.png" width="200" height="200" alt="BeCoder logo" />

# BeCoder

A Windows programming environment for OI / ICPC and everyday C/C++ practice.

[简体中文](README.md) · **English**

[Download](https://github.com/Bc408/BeCoder-IDE/releases) · [User guide](docs/getting-started.md) · [Documentation](docs/README.md) · [Feedback](https://github.com/Bc408/BeCoder-IDE/issues)

</div>

BeCoder brings problem reading, coding, local sample testing, submission and judge results into one editing environment. Start writing and running C/C++ after installation. OJ Connect links the editor to five popular online judges; Beacon, the optional AI companion, helps explain problems, discuss code and draft notes in the conversation.

## Features

| Capability | What it provides |
| --- | --- |
| Ready to use | Bundled GCC 16.2.0 and clangd, local C17 / C++20 defaults, current-program completion, signatures, symbol navigation, formatting and GCC error diagnostics |
| Compile and run | Run / Run With Input, a dedicated BC panel and the native terminal; a same-directory `input` file can supply stdin |
| OJ Connect | Luogu, AtCoder, Codeforces, Nowcoder ACM and public Lanqiao practice; read problems, select a site compiler, submit on your command and follow the resulting judge record from the current source |
| Problem translation | New configurations use keyless Microsoft Translator by default, with configured models also available; retain the original, formulas and code, cancel requests or retranslate |
| Local sample testing | Explicitly import problem samples into CPH for the same source; import more problem sources from the browser, edit samples, run them in batches and compare output |
| Home and browser | Search, open an OJ or create C/C++ files and notebooks from Home; switch between website login, problems and source in one workbench |
| Reading and notes | [Offline PDF reading](extensions/becoder.pdf/README.md) with thumbnails, an outline and full-text search, Markdown / Mermaid and BeCoder Notebook with user-run C/C++ code blocks |
| Code screenshots | CodeSnap's shutter copies a PNG image to the system clipboard by default and confirms success; saving to a chosen location remains configurable |
| Beacon | DeepSeek, Alibaba Cloud Bailian, Moonshot, Ollama and custom Responses services; streamed responses, formulas, image input and controllable file access and web search |
| Familiar editing | Simplified Chinese / English, One Monokai, Modern UI and compact layout; extensions through Open VSX or local VSIX files |

Beacon requires your own model configuration. Model and network features depend on the provider; editing, compilation and ordinary sample testing do not require AI. See [Beacon usage](extensions/becoder.beacon/README.md) for current capabilities and the [user guide (Chinese)](docs/getting-started.md) for installation and core programming workflows.

## Installation and first run

BeCoder supports **64-bit Windows 10 and later**. Download Setup from [GitHub Releases](https://github.com/Bc408/BeCoder-IDE/releases) and choose the application or Portable mode. Both include the compiler and language service, and both request administrator privileges during installation.

**Back up your configuration files before upgrading.** If you agree to overwrite the existing installation, Setup deletes everything in the installation folder, including `data` and `coding`.

1. Choose a dedicated installation folder. Its path must use ASCII characters, be no longer than 70 characters and must not be a drive root.
2. On first launch, open the bundled `coding/helloCoder.cpp`, click the Run button at the top right of the editor and read the program output.
3. Open a separate folder for your own source files, and trust that workspace once you have checked it. Keep your code, problems and notes outside the installation folder so that they are easier to retain and back up.

Application mode provides a Start menu entry and a Windows uninstaller. Portable mode is useful for keeping separate environments or carrying the whole installation between computers. See the [user guide](docs/getting-started.md) for the full installation procedure.

## Basic workflows

### Run: compile and run a program

Open a C/C++ source file and click the Run button at the top right, or press **F5**. BeCoder saves the source, compiles it with the bundled GCC and runs it in the **BC** panel below. Type into that panel when the program requests input.

To reuse a fixed input, create a regular file named exactly `input`, without an extension, beside the source file and put your test data in it. Open the arrow menu beside Run and choose **Run With Input**, or press **Shift+F5**. The file contents are supplied to the program as standard input.

![BeCoder in English: a completed BC panel run with input 20 30 and output 50](resources/readme/en/run.png)

*Write code in the editor, then enter data and read compiler messages and program output in the BC panel.*

BC is a dedicated run panel. Open a separate native terminal for system commands. Compiler errors and program output help you investigate a problem; use test cases to check your implementation step by step.

### Get Problem: open the statement beside your source

1. Open and trust your contest folder. Visit a supported OJ through Home or the OJ Connect sidebar and open a problem page.
2. Click **Get Problem** in the built-in browser toolbar. BeCoder creates a `.cpp` using the site/contest naming rules, or reuses the matching source in the target folder, and opens a separate statement view.
3. Read the statement beside your code. The default layout places source on the left and the statement on the right. For an existing source, **Ctrl+Alt+P** opens its statement.

![BeCoder in English: Luogu P1001 statement beside its C++ source](resources/readme/en/get-problem.png)

*After Get Problem, source and statement appear side by side in the same window.*

Get Problem does not automatically import CPH samples. Use the statement's language selector to choose the original or a translation. New configurations use keyless Microsoft Translator by default; a configured model can be selected separately in Beacon Settings. See [OJ Connect](extensions/becoder.oj-connect/README.md) for site, sign-in and submission coverage.

### CPH: import samples, test and compare output

1. Click the **CPH icon** in the statement to associate its samples with this source. Alternatively, choose **Import to CPH** from the arrow menu beside the browser's Get Problem button.
2. Press **Ctrl+Alt+B** to run samples, or **Ctrl+Alt+D** to focus the judge.
3. Inspect each result and expand its input, expected output and actual output. Edit samples or add your own cases, then run them again to check boundaries.

![BeCoder in English: all CPH samples passed, with input, expected output and actual output expanded](resources/readme/en/cph.png)

*Run samples in CPH and compare input, expected output and actual output.*

Passing local samples does not guarantee acceptance by the judge. CPH can import samples from more sites than the five that support direct submission through OJ Connect.

### OJ Connect: submit and follow the verdict

Sign in to the site in the built-in browser and choose the site's compiler in the statement. Focus your source and press **Ctrl+Alt+S**, or click the submit icon in the statement. BeCoder submits the current draft, including unsaved edits.

You can keep typing while the verdict updates. The verdict tab does not take input focus. If you switch files or pages, the result updates in a background tab. If you cannot confirm that the judge received your code, check the original attempt before submitting again.

### PDF: find a problem or jump to a chapter

Open a local PDF and press **Ctrl+F** to search its text in the sidebar. Select a result to go to the match, or press **Ctrl+G** to jump to a page. For PDFs with bookmarks, press **Ctrl+Shift+O** to choose a chapter or click the chapter breadcrumbs above the document. Image-only scans are not searchable.

### Notebook: keep explanations, code and experiments together

Create a **BeCoder Notebook** from Home, or use the linked-notebook button at the top right of a C/C++ editor to create notes for that source.

1. Use Markdown cells for your interpretation of the problem, derivations and review notes.
2. Add a C/C++ code cell, then an **input cell** below it containing test data.
3. Click the input cell's Run button. It runs the nearest C/C++ code cell above it and displays the output in the notebook. Save your notes as a `.bcnb` file.

![BeCoder in English: explanations, an independent code cell with line numbers, input and execution output](resources/readme/en/notebook.png)

*One notebook contains explanations, code with line numbers, test input and real program output.*

Each code cell is an independent program; variables and declarations are not shared with adjacent cells. Notebook works independently. A linked notebook and its original source are edited separately after creation. See the [Notebook guide](extensions/becoder.notebook/README.md) for details.

### Beacon: discuss your own attempts

Click **Beacon** at the top right of the editor. To chat, ask follow-up questions or analyze errors, configure a model service in Settings and select a chat model. The default Microsoft Translator and online dictionary work without a chat model. Local programming, sample testing and Notebook also work without an AI service.

Right-click selected text to see the actions available in that [view](docs/getting-started.md#划词与整题翻译).

- **Ask Beacon** adds only the selection to the main chat draft. You can review it, remove it or add a question before sending. This works in code and Markdown source, editable Notebook cells, completed answers in the main chat, and both the quoted text and completed answers in an **Ask about Quote** tab.
- **Ask about Quote** opens a temporary tab where you can write and send a question. Use it on web pages in the built-in browser, PDFs, OJ Connect statements, Markdown previews, rendered Notebook cells and outputs, completed Beacon answers and eligible text in the auxiliary window. Continue the conversation in the same tab.
- **Translate Selection** starts immediately in any of these views. Phrases and sentences use your chosen translation service. For a single English word, BeCoder checks [local competitive programming meanings](docs/beacon/offline-dictionary.md) and [UApiPro general meanings](https://uapis.cn/docs/getting-started/privacy-policy) in parallel, listing competitive programming meanings first.

Online lookups send the word without its surrounding text. Do not use the online dictionary if you are under 14. Lookups use guest access unless you save a personal API key under **Beacon → Settings → Translation**. Beacon translates the original selection automatically only if both dictionaries confirm there is no entry. If a lookup fails, choose **Use regular translation**. Online definitions are for reading only. Beacon excludes them from follow-ups and disables quoting and translation on those passages.

Hover over a uniquely identified BeCoder GCC error and choose **Analyze Error with Beacon** to send the diagnostic and the full file, including unsaved changes, to the chat model.

Translation, quoted questions and error analysis share a floating window inside the workbench. Its contents stay out of the main chat history. Minimizing keeps tasks running. Closing the window closes all tabs and cancels their requests. When you choose **Regenerate response**, the original answer and all later turns stay visible until the new answer starts appearing. Your draft is preserved.

In the main chat, you can ask about the current problem, visible source code or notes.

> I have implemented this approach, but one test case gives an unexpected result. Please help me check the boundary conditions first. Give me hints rather than the complete code for now.

![BeCoder in English: Beacon reads the current A+B source and explains input, output and boundary cases](resources/readme/en/beacon.png)

*Discuss boundary conditions, output and possible changes alongside your own source.*

Describe the problem, your reasoning and what you have already tried so that the discussion can address a specific difficulty. Check model answers, then run your changes, compare the output and make sure you understand the result. See the [Beacon guide](extensions/becoder.beacon/README.md) for current capabilities, workspaces and modes.

## Common settings

Open **Settings → Extensions → BeCoder IDE Features** to manage personal compiler settings shared by Runner, CPH, Notebook, GCC checks and clangd. The defaults are C17/C++20, with `-O2`, `-Wall` and `-DDEBUG` for both C and C++. You can change or clear the flags.

Get Problem and Import to CPH share one personal source template, disabled by default. Enable it and edit the native snippet in `becoder.template.body` through settings JSON. Templates apply only to files created by the current request; reused sources retain their code and unsaved edits. See the [user guide](docs/getting-started.md) for directory, reading-side and template settings.

Editing and navigation serve the current independent source or current Notebook code cell. References and automatic edits stay within the current real document; included headers remain available for navigation. See [C/C++ language services](extensions/llvm-vs-code-extensions.vscode-clangd/README.md) for the full scope.

## Data, updates and removal

Settings, extensions, caches and toolchains live in `data` inside the installation folder, independently of system Visual Studio Code. Back up your workspaces, `.beaconWork` conversations and `.notebook` linked notes as well.

If you confirm an overwrite, Setup deletes and replaces the entire installation folder. In addition to your configuration files, back up any code, notes or other files you want to keep. Store the backup outside the installation folder. Workspaces outside the installation folder are not replaced. Obtain new versions from GitHub Releases and run Setup explicitly.

- **Application mode:** use the Windows app uninstall entry. Removal deletes managed program files and the entire `data` folder, and removes the installation registration and associated shortcuts. Files you added outside `data` may remain.
- **Portable mode:** close BeCoder and delete the entire installation folder. Manually remove any desktop shortcut created during installation.

Source files, `.beaconWork` and `.notebook` outside the installation folder are retained by these removal procedures. See [installation, data and removal](docs/getting-started.md) for the complete boundaries.

## Why I built BeCoder

I started BeCoder to reduce the preparation needed to begin competitive programming and make solving problems and studying more comfortable.

Downloading a compiler, configuring a runtime and installing VS Code and browser extensions can take considerable time away from learning. BeCoder tries to take care of that preparation, helping beginners get started and providing convenient tools for people who continue to study programming, algorithms and data structures or take part in contests.

BeCoder is built on Code - OSS. All BeCoder-specific development and modifications have been carried out by Codex; I have not personally read or written that code. I hope to use AI to build tools, then put those tools to work for students. I also hope students can retain their enthusiasm for computer science fundamentals and find their direction as AI changes what is possible. Even as AI takes on more work, learning to program, understanding algorithms and data structures, and developing independent analysis and debugging skills remain worth taking seriously.

## Documentation and development

- [User guide (Chinese)](docs/getting-started.md): installation, importing problems, running code, layout and data management.
- [Development guide (Chinese)](docs/development.md): dependencies, source checks, builds and contributions.
- [Distribution and installation (Chinese)](docs/distribution.md): installation, data and release rules; past deliveries are indexed in [maintenance history (Chinese)](docs/maintenance-history.md).
- [Beacon requirements and architecture (Chinese)](docs/beacon/README.md): capability requirements, current tool contracts, foundation architecture and implementation/validation status; future requirements are not delivered features.
- [Product direction (Chinese)](VISION.md): experience goals, module responsibilities and long-term boundaries.
- [Documentation index (Chinese)](docs/README.md): feature references, confirmed requirements and implementation status.
- [GitHub Issues](https://github.com/Bc408/BeCoder-IDE/issues) · [Security policy](SECURITY.md).

BeCoder is based on **Code - OSS 1.150.0** and **Electron 43.10.1**, with application data independent of system Visual Studio Code installations.

## Acknowledgements and license

Many of BeCoder's core experiences build on the work of open-source authors. Special thanks to these projects and their contributors:

| Project | Author / team | Contribution to BeCoder |
| --- | --- | --- |
| [Competitive Programming Helper (CPH)](https://github.com/agrawal-d/cph) | Divyanshu Agrawal and contributors | The foundation for sample management, judging interactions and output comparison |
| [Competitive Companion](https://github.com/jmerle/competitive-companion) | Jasper van Merle and contributors | Problem and sample parsers for multiple online judges |
| [vscode-luogu](https://github.com/yltx/vscode-luogu) | 引领天下 (yltx) and contributors | The foundation for OJ Connect's reused problem, submission and judge-result components, and Luogu interactions |
| [C/C++ Compile Run](https://github.com/danielpinto8zz6/c-cpp-compile-run) | Daniel Pinto and contributors | The upstream foundation for BeCoder Runner's compile-and-run workflow |
| [CodeSnap](https://github.com/kufii/CodeSnap) | Adrien Pyke (adpyke) and contributors | Code screenshots and sharing |
| [One Monokai Theme](https://github.com/azemoh/vscode-one-monokai) | Joshua Azemoh and contributors | The foundation for BeCoder One Monokai's colors and syntax presentation |
| [Code - OSS PDF Preview](https://github.com/microsoft/vscode/tree/1.150.0/extensions/pdf-preview) / [PDF.js](https://github.com/mozilla/pdf.js) | Microsoft, Mozilla and contributors | Preview and offline rendering for the BeCoder PDF reader |

Special thanks to [KevinHuangIsLearning](https://github.com/KevinHuangIsLearning) and the contributors to [ShortestPath IDE](https://github.com/KevinHuangIsLearning/shortestpath-ide). Its exploration of integrating competitive-programming workflows into Code - OSS inspired BeCoder's product direction and user experience.

We also thank [Code - OSS](https://github.com/microsoft/vscode), [Electron](https://github.com/electron/electron), [GCC](https://gcc.gnu.org/), [clangd](https://clangd.llvm.org/) and the authors and maintainers of other bundled components. See the [license index](licenses/README.md) and [component inventory](resources/oi-defaults/BUNDLED-COMPONENTS.json) for sources and licenses.

The BeCoder product is licensed under [GPL-3.0-or-later](LICENSE). Inherited Code - OSS code and bundled third-party components retain their own licenses; see [ThirdPartyNotices.txt](ThirdPartyNotices.txt). Provider marks identify services and do not imply endorsement.
