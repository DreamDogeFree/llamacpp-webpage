# 文件图标资源（离线内置）

左侧边栏「文件」模式使用的三套文件 / 文件夹图标，全部为本地 SVG 文件，运行时不访问任何网络。

| 风格目录 | 来源 | 版本 | 许可 |
| --- | --- | --- | --- |
| `catppuccin/mocha`、`catppuccin/latte` | [catppuccin/vscode-icons](https://github.com/catppuccin/vscode-icons) | main（1.26.0） | MIT（见 `catppuccin/LICENSE`） |
| `material` | [material-extensions/vscode-material-icon-theme](https://github.com/material-extensions/vscode-material-icon-theme) | npm `material-icon-theme@5.41.0` | MIT（见 `material/LICENSE`） |
| `vscode` | [vscode-icons/vscode-icons](https://github.com/vscode-icons/vscode-icons) | master | MIT（见 `vscode/LICENSE`） |

## 目录约定

每个风格目录下的文件名是统一的「规范 key」，与图标库原始文件名无关（下载阶段做了重命名）：

- 文件：`<key>.svg`，例如 `javascript.svg`、`typescript.svg`、`react.svg`、`react-ts.svg`、`markdown.svg`、`image.svg`、`npm.svg`、`docker.svg`、`folder-src.svg`……
- 文件夹：`folder.svg` / `folder-open.svg`（通用），以及 `folder-<name>.svg` / `folder-<name>-open.svg`（具名文件夹，如 `folder-src.svg`、`folder-styles.svg`）。
- `catppuccin` 分 `mocha`（深色主题）与 `latte`（浅色主题 `day`）两套风味，切换主题时自动换用对应目录。

规范 key 与文件名 / 后缀 / 文件夹名的映射在 `src/sidebar/file-icon-map.js` 中维护；渲染逻辑在 `src/sidebar/file-icons.js`。
`node scripts/check.mjs` 会校验所有风格目录下每个规范 key 的 SVG 是否齐全。
