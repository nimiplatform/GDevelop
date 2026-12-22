# GDevelop 游戏引擎

GDevelop 是一款开源、无代码的 2D/3D 游戏与互动故事创作工作台，提供可视化场景编辑器、对象行为与事件表编排能力。

## 立即开始使用

- **无需登录即可创作**。新建项目，在 2D 场景中摆放对象、编排事件，然后点击“预览”在独立窗口运行游戏。
- **网页版的预览有大小限制**。游戏在隔离环境中运行，无法联网或保存游戏进度。需要实时编辑 3D 场景、调试或录制时，请使用桌面版。
- **使用 AI Game Studio 构思与搭建原型**：点击顶部标题栏的 **AI Game Studio**，使用 Nimi 配置的大模型流式生成游戏设计方案、场景对象清单、事件表逻辑蓝图与互动对话树，并一键生成可直接在 GDevelop 中打开编辑的初始游戏项目。
- **按需生成游戏精灵与音效**：在 AI Game Studio 中可选使用 **Sprites**（图像生成）与 **SFX**（音效生成）槽位生成角色精灵、场景背景与游戏音效并导出至项目。
- **保存到 Nimi PC 项目存储**：可将当前编辑的 GDevelop 项目或 AI 生成的初始项目显式保存至 Nimi PC 托管存储（索引位于 `gdevelop/v1/projects.json`，超过 200 KiB 的项目 JSON 自动写入二进制资产存储），并随时按需重新加载。

## 模型配置与连接说明

本地编辑和浏览无需登录。仅当你主动触发 AI 生成或 Nimi PC 保存/加载操作且尚未连接或未配置对应模型槽位时，Nimi 才会按需打开 Nimi Center 引导配置：

- **AI Game Designer & Event Architect**（`designer`，`text.generate`，用于游戏设计与初始项目生成）
- **AI 2D Sprite & Concept Artist**（`sprites`，`image.generate`，可选）
- **AI Game Sound Designer**（`sfx`，`audio.sound_effect.generate`，可选）

## 数据说明与限制

- 编辑器偏好设置与本地导出保留在当前设备或浏览器中。
- 仅当你主动点击保存到 Nimi PC 时，项目数据才会写入当前已连接的 Nimi PC 应用存储目录。
- 本 Nimi 适配版已禁用上游 GDevelop 云端遥测分析与 Service Worker 注册；上游 GDevelop 云服务功能为可选项，不强制登录。

## 帮助与源码

- 适配仓库：https://github.com/nimiplatform/GDevelop
- 上游项目：https://github.com/4ian/GDevelop
- 问题反馈：https://github.com/nimiplatform/GDevelop/issues
