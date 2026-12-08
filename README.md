# TANK ARENA · 八人坦克联机

基于 **Node.js + Socket.IO + Canvas** 的 8 人权威服务端实时联机坦克对战游戏，内置多流派战术 AI 与基于 **QuickJS WebAssembly** 隔离沙箱的在线 AI 脚本工作台。

---

## 核心特性

- **8 参战席 + 3 观战席联机大厅**
  - 6 位房间码与一键邀请链接加入，断线自动重连同步战局。
  - 支持参战席与 `1 / 2 / 3` 号观战席点击自由换位，房主可跨区拖拽卡片编排席位与阵营。
- **权威服务端物理与跳弹机制**
  - 服务端 `60Hz` 刚体碰撞、射线寻路与墙壁弹道反弹（注意防自伤），客户端 `20Hz` 快照插值 + `60fps` 丝滑渲染与纯 Web Audio 合成音效。
- **三大模式 × 三档火力 × 五张迷宫地图**
  - **模式**：`混战`（各自为战）、`阵营`（红/蓝/绿/黄自由分队，可选友军误伤）、`BOSS`（全员合力讨伐强化机动与弹药的高血量 Boss，支持 `2–30 HP` 调节）。
  - **火力**：`7发 · 2:00`（弹雨）、`3发 · 1:15`（标准）、`10发 · 2:30`（狂暴）。
  - **地图**：十字要塞（`10×10`）、工业废墟（`12×12`）、双堡迷阵（`8×8`）、风车迷宫（`8×8`）、错层迷宫（`8×8`）。
- **多战术 AI 与在线沙箱工作台（`/admin/ai`）**
  - 出厂内置 `GPT`、`Claude`、`DeepSeek`、`Gemini`、`Qwen` 五款不同战术风格的 AI。
  - 提供独立管理后台 `/admin/ai`：支持 JSON 导入/编辑、6 秒仿真试跑验证、版本历史回滚与在线热发布；自定义脚本运行在独立 Worker 线程的 QuickJS 虚拟机中（无文件/网络权限，单实例 `8 MB` 内存上限与 `35 ms` 决策预算）。
- **桌面与移动端双端适配**
  - 桌面端支持 `WASD` / 方向键移动转向、`Space` 开火；触屏设备自动启用虚拟摇杆与开火键，支持开战自动全屏。

---

## 快速开始

### 环境要求

- **Node.js** `>= 22.13.0`（使用内置 `node:sqlite` 与 `node:test`）

### 安装与启动

```bash
npm ci
npm start
```

启动后默认访问：

- **游戏大厅**：`http://127.0.0.1:3000`
- **AI 管理台**：`http://127.0.0.1:3000/admin/ai`
- **健康检查**：`http://127.0.0.1:3000/health`

### 运行测试

```bash
npm test
```

---

## 环境变量配置

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | 监听地址（公网或局域网部署可设为 `0.0.0.0`，建议配合 HTTPS 反向代理） |
| `PORT` | `3000` | HTTP 与 WebSocket 监听端口 |
| `TANK_DATA_DIR` | `./data` | SQLite 数据库（`ai.sqlite`）与默认管理员密码文件持久化目录 |
| `TANK_ADMIN_PASSWORD` | 自动生成 | `/admin/ai` 登录密码（至少 12 位）；未设置时首次启动自动生成于 `data/admin-password` |

---

## 目录结构

```text
.
├── client/                 # 前端静态资源
│   ├── index.html          # 首页、备战大厅与对战视图
│   ├── app.js              # Socket 状态同步、大厅交互与输入控制
│   ├── renderer.js         # Canvas 战场渲染与 Web Audio 合成音效
│   ├── home-scene.js       # 首页动态背景场景
│   ├── arena.css           # 首页与备战大厅样式及微交互动效
│   ├── battle.css          # 对战 HUD、虚拟摇杆与结算浮层样式
│   └── admin/              # /admin/ai 在线 AI 脚本编辑与试跑界面
├── server/                 # 服务端逻辑
│   ├── index.js            # Express + Socket.IO 入口
│   ├── RoomManager.js      # 房间生命周期与房间码管理
│   ├── GameRoom.js         # 大厅编排与 60Hz 权威对战物理循环
│   ├── ai/                 # 出厂 AI 算法与 QuickJS Worker 沙箱执行器
│   └── admin/              # SQLite 存储、试跑模拟与管理 API
├── shared/                 # 前后端共享常量、地图墙体与几何物理计算
│   ├── constants.js
│   └── physics.js
├── test/                   # Node.js 单元测试套件
└── AI管理.md               # 自定义 AI 工作台与脚本接口详细说明
```

更多自定义 AI 编写规范与 `decide(state, profile)` 接口说明，请参阅 [AI管理.md](./AI管理.md) 与 [AI生成提示词.md](./client/admin/AI生成提示词.md)。
