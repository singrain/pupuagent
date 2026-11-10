# Pupu 形象候选素材 · 2026-11-09

状态：用户已于 2026-11-09 确认整体方向并授权在 main 替换。此目录保留原始提案；正式素材及接入说明见 ../../BRAND.md。用户要求编译后不要重启正在工作的 Pupu。

## 已选方向

以用户提供的浅蓝色、略微歪头、右侧小手贴脸的思考形象为唯一视觉基准。保留宽圆身体、深蓝椭圆眼睛、小嘴和柔和立体质感；不使用此前 B 方向的头顶弯角。

## 当前素材与使用位置盘点

| 类别 | 当前来源 | 使用位置 / 后续处理 |
| --- | --- | --- |
| Mac App Icon | macos/Runner/Assets.xcassets/AppIcon.appiconset/ | 7 个 PNG：16、32、64、128、256、512、1024px；10 条 1x/2x 索引记录。确认母版后派生，避免逐尺寸生成造成差异。 |
| 图标生成器 | tool/generate_app_icon.dart | 当前从旧 PupuPainter 生成；替换时同步更新，避免重新生成覆盖新形象。 |
| 常规角色 | lib/pupu/pupu_painter.dart | 程序绘制 idle/listen/think/happy/sleep 五态；支持呼吸、眨眼、视线、按压、开心弹跳。需要配套渲染方案，不能只替换 PNG。 |
| 左右贴边角色 | PupuPainter._paintPeek | 侧转头部，两只小手扶边；需独立检查左右姿势，不能简单横向裁切。 |
| 工作态 | assets/design/pupu-working.png | PupuCharacter 中工作态共用，桌面、贴边、灵动岛等入口使用；带低矮银色笔记本。 |
| 大窗口标题标记 | lib/main.dart 中 26×23 CustomPaint | PupuPainter 的单色模式；需保留小尺寸辨识度，并验证浅深背景。 |
| 灵动岛 | lib/main.dart 中 PupuCharacter | 复用角色，尺寸较小；需验证体积感缩小后五官仍清楚。 |
| 网页端头像 | harness/remote-web/pupu.png | index.html 顶栏图片；可由确认后的透明角色母版派生。 |
| 网页 / PWA 图标 | harness/remote-web/ | icon-256.png、icon-512.png、apple-touch-icon.png（256px）、favicon-32.png、favicon.ico；与头像合计 6 个文件。 |
| 设计参考 | assets/design/pupu-approved-reference.png | 原有参考；新候选确认后再决定更新。 |
| 交互预览 | docs/pupu-interaction-preview.png | 文档预览图；运行界面替换完成后重新截图，不把概念图当运行截图。 |

macOS 原生状态栏目前显示文字 pupu，没有独立状态栏图片。PupuIcon 是通用操作线稿图标集，不是角色头像，本轮无需重绘。未发现项目中另有角色 JPG/SVG/WebP 素材。

## 本轮候选

- approved-input.png：用户选定原图留档。
- app-icon-candidate.png：保留所选思考姿势，适配暖白圆角图标底板。
- character-states-review.png：待机、倾听、思考、开心、睡眠五态对照稿。
- working-candidate.png：同一角色在银色笔记本前工作，透明背景候选。
- edge-and-small-review.png：左右贴边、彩色小尺寸与单色标记方向稿。
- generation-prompts.json：内置 imagegen 所用提示词与透明背景设置。

五态和适配图是审阅用总览，不是可直接切片上线的动画资源。用户确认后再生成独立透明素材、派生各尺寸图标，并验证角色一致性、透明边缘、深浅底色、小尺寸可读性及现有互动行为。

## 初步视觉检查

- 图标与五态保留了所选角色的浅蓝色、歪头神态与圆润体积；应用图标底板是新增的暖白圆角适配方案，需要用户确认。
- 工作态已生成透明候选，但顶部和侧缘仍有少量浅色杂边；当前不适合直接用于深色桌面，正式导出前需要修正并复查。
- 左右贴边已给出侧转头部、两手扶边的方向；单色标记的手部内轮廓仍偏细，应在实际 26×23px 下进一步简化。
- 小尺寸一栏是方向演示，不是实际 16/24/32px 可读性验证。五态目前为审阅总览，尚未生成逐帧动画或接入现有互动。

## 待确认

1. 图标是否保留原图的思考姿势与暖白底板。
2. 五态的比例、颜色、表情是否统一且符合预期。
3. 工作态笔记本遮挡程度、贴边探头和单色小标记是否接受。

确认之前不修改应用代码、pubspec、现有图标、工作态图片或网页引用。

## 原图切片修正

用户指出程序绘制版本偏离五态原图，已改为 `pupu-states/` 完整原图切片。旧身体层归档为 `superseded-body-layer.png`，不再由应用加载。正式说明以 `../../BRAND.md` 为准。
