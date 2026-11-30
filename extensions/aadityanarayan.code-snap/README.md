# CodeSnap

📸 Take beautiful screenshots of your code in VS Code!

This is BeCoder's bundled adaptation of CodeSnap 1.3.4. The shutter defaults to copying a PNG image; an existing explicit `codesnap.shutterAction` setting is retained. Upstream attribution and the MIT license remain in [LICENSE](LICENSE).

## Features

- Quickly save screenshots of your code
- Copy screenshots to your clipboard
- Show line numbers
- Many other configuration options

## Usage Instructions

1. Open the command palette (Ctrl+Shift+P on Windows and Linux, Cmd+Shift+P on OS X) and search for `CodeSnap`.
2. Select the code you'd like to screenshot.
3. Adjust the width of the screenshot if desired.
4. Click the shutter button to copy the screenshot as a PNG image to the system clipboard. BeCoder confirms a successful write with **Code screenshot copied to clipboard. Ready to paste.** A failed copy displays an error instead.

**Tips**:

- You can also start CodeSnap by selecting code, right clicking, and clicking CodeSnap
- If you'd like to bind CodeSnap to a hotkey, open up your keyboard shortcut settings and bind `codesnap.start` to a custom keybinding.
- To choose a location and save `code.png`, set `codesnap.shutterAction` to `save`. You can also click the image and use the copy keyboard shortcut (Ctrl+C on Windows and Linux, Cmd+C on OS X).

## BeCoder 简体中文说明

选中代码，从右键菜单或命令面板打开 CodeSnap，调整预览后点击摄像头。默认将 PNG 图片复制到系统剪贴板，成功后右下角提示“代码截图已复制到剪贴板，可直接粘贴。”；失败显示错误，不提示成功。将 `codesnap.shutterAction` 改为 `save` 后，摄像头会打开保存位置选择窗口。已有显式设置保持不变。

## Examples

[Material Theme](https://marketplace.visualstudio.com/items?itemName=Equinusocio.vsc-material-theme) + [Operator Mono](https://www.typography.com/fonts/operator/styles/operatormono)

![Example 1](https://raw.githubusercontent.com/kufii/CodeSnap/master/examples/material_operator-mono.png)

[Nord](https://github.com/arcticicestudio/nord-visual-studio-code) + [Cascadia Code](https://github.com/microsoft/cascadia-code)

![Example 2](https://raw.githubusercontent.com/kufii/CodeSnap/master/examples/nord_cascadia-code.png)

Monokai + [Fira Code](https://github.com/tonsky/FiraCode)

![Example 3](https://raw.githubusercontent.com/kufii/CodeSnap/master/examples/monokai_fira-code.png)

## Configuration

CodeSnap is highly configurable. Here's a list of settings you can change to tune the way your screenshots look:

**`codesnap.backgroundColor`:** The background color of the snippet's container. Can be any valid CSS color.

**`codesnap.boxShadow`:** The CSS box-shadow for the snippet. Can be any valid CSS box shadow.

**`codesnap.containerPadding`:** The padding for the snippet's container. Can be any valid CSS padding.

**`codesnap.roundedCorners`:** Boolean value to use rounded corners or square corners for the window.

**`codesnap.showWindowControls`:** Boolean value to show or hide OS X style window buttons.

**`codesnap.showWindowTitle`:** Boolean value to show or hide window title `folder_name - file_name`.

**`codesnap.showLineNumbers`:** Boolean value to show or hide line numbers.

**`codesnap.realLineNumbers`:** Boolean value to start from the real line number of the file instead of 1.

**`codesnap.transparentBackground`:** Boolean value to use a transparent background when taking the screenshot.

**`codesnap.target`:** Either `container` to take the screenshot with the container, or `window` to only take the window.

**`codesnap.shutterAction`:** `copy` (BeCoder default) copies the PNG image to the system clipboard; `save` opens a dialog to choose its file location.

## Acknowledgements

The great [Polacode](https://github.com/octref/polacode), for the initial concept.

[Carbon](https://carbon.now.sh/) for some design inspiration.
