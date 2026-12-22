# 伙伴表情模块

表情图案已经和主程序分离。主程序（`app.js`）不含任何图案数据，只通过 `window.BuddyExpressions` 接口读取表情并渲染。开发者新增表情时，只写一个独立文件并在这里注册即可，不用改主程序。

## 文件结构

```
expressions/
  expressions.js   # 接口与注册表（不要改）
  expr-smile.js    # 示例表情：笑脸
  expr-wink.js     # 示例表情：眨眼
  README.md        # 本文档
```

加载顺序由 `index.html` 的 `<script>` 标签决定：先 `expressions.js`（接口），再各个 `expr-*.js`（注册），最后 `app.js`（消费）。

## 新增一个表情（3 步）

**第 1 步**：新建 `expressions/expr-你的表情.js`，内容如下（照 `expr-smile.js` 改）：

```js
(function () {
    'use strict';
    if (!window.BuddyExpressions) return;

    window.BuddyExpressions.register({
        id: 'angry',              // 唯一英文 id，不能重复
        name: '生气',             // 显示名称（按钮上看到的）
        desc: '皱眉生气',         // 可选，描述
        palette: {                // 可选；字符 -> 颜色，'.' 表示透明
            '.': null,
            'R': '#FF5C5C',       // 可自定义任意字符做颜色
            'K': '#222428',
            'W': '#FFFFFF'
        },
        frames: {
            // open 帧必须有；每行一个字符串，所有行等长（比如 32×32）
            open: [
                '................................',
                '...........RRRRRRRRRR...........',
                '................................'
                // ... 共 32 行
            ],
            // blink 帧可选；只有提供它，这个表情才会自动眨眼
            blink: [
                '................................',
                '................................'
                // ... 共 32 行
            ]
        }
    });
})();
```

图案既可以直接手写字符串数组，也可以用循环/几何函数生成（见 `expr-smile.js` 的 `build()`）——只要最终传给 `frames` 的是等长的字符串数组即可。

**第 2 步**：在 `index.html` 的 head 里，表情脚本区加一行（放在 `expressions.js` 之后、`app.js` 之前）：

```html
<script src="expressions/expr-你的表情.js"></script>
```

**第 3 步**：刷新页面。新表情会自动出现在右侧「伙伴」标签下方的选择按钮里，点击即可切换。选择会保存到 localStorage，刷新后保持。

## 图案规则

- `frames.open` 是必须帧（静止/常态），`frames.blink` 可选（眨眼瞬间）。
- 每个帧是**正方形字符矩阵**：行数 = 列数，每行字符串长度必须相同。注册表会自动校验，尺寸不一致会在控制台报错且该表情不生效。
- 字符只是颜色代号，具体颜色由 `palette` 决定；不在 `palette` 里的字符会被当作透明（不绘制）。
- 尺寸不限（当前示例是 32×32），画布会按矩阵尺寸自动设置并按 CSS 放大显示。

## 主程序怎么用接口（供参考，通常不用改）

```js
window.BuddyExpressions.list()                 // 所有表情摘要 [{id,name,desc,size,frames}]
window.BuddyExpressions.get('smile')           // 取某个表情完整对象
window.BuddyExpressions.current()              // 当前选中的 id
window.BuddyExpressions.select('angry')        // 选择表情（AI 将来调这个即可）
```

将来要让 AI 选择表情时，只需让 AI 输出表情 id，然后调用 `BuddyExpressions.select(id)` 并刷新画布——主程序已经预留了 `selectBuddyExpression(id)` 这个入口。
