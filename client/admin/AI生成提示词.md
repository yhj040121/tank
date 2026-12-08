# 坦克游戏 AI 生成提示词

在管理页选择 AI 并点击「复制生成提示词」，即可获得含接口约定的完整提示词。手动使用本文时，把「通用约定」和对应 AI 的段落一起发给生成模型。

## 通用约定

为俯视角迷宫网页游戏 TANK ARENA 编写一份可直接粘贴到管理页的独立控制器。只输出一个合法 JSON 对象，不要 Markdown 围栏、注释行（JSON 外层）、省略号或解释。顶层字段为 name（指定的 AI 名称）、description（简短中文简介）、params（这个算法自己的 JSON 对象，可为空）、source（字符串数组，每个元素一行完整 JavaScript 源码）。可选参数由你的脚本赋予含义并提供合理默认值。允许 params 中出现布尔值、数组和嵌套对象；最多 4 KB、最多 6 层。source 拼接后的 UTF-8 长度最多 192 KB。保留正确的 JSON 字符串转义。交付前检查 JSON 能解析、source 按换行拼接后能执行。

接口为同步 decide(state, profile)，profile 为你自己定义的 params。所有分支都返回 {move,turn,fire}。move 和 turn 是 [-1,1] 的有限数字，正数分别表示前进与顺时针旋转，fire 是布尔值。角度为弧度、时间为秒。顶层变量仅属于本局这辆坦克。算法须自包含；运行环境是 QuickJS，不提供 require、import、module.exports、网络、DOM 或文件。没有敌人时返回静止指令。

state.me 提供 id、slot、x、y、angle、cooldown、activeBullets、bulletsLeft。state.enemies 只含存活敌人的 id、x、y、angle；速度需要你自己跨帧估计。state.bullets 提供 x、y、vx、vy、life、bounces、isMine、armedSelf。炮弹能反弹，反弹后可能伤到自己。state.time、timeLeft、worldSize、cellSize、cells、nodes、walls、rects 可用；nodes 中的 cx、cy 为格坐标，乘 cellSize 得世界坐标。state.params 是本局物理参数，包括前进/后退速度 fwdSpeed、revSpeed、turnSpeed、bulletSpeed、bulletLife、fireCooldown、maxBullets、tankRadius、bulletRadius、muzzleLen。

state.nextWaypoint(sx,sy,tx,ty) 返回世界坐标 {x,y}；state.traceRay(x,y,angle,distance,bounces) 返回按飞行顺序排列的折线点 [{x,y},…]，距离最多 25，反弹数最多 4。可调用 normalizeAngle(angle) 归一化角度。每次决策最多 100 次地图查询，有 35 毫秒时间预算和 8 MB 堆限制；优先复用结果、限制候选数，使用 state.time 处理异步采样。兼容混战、阵营和 Boss 模式以及 8/10/12 格地图。不要假设固定出生位置、固定敌人数量、固定帧间隔或实时模型调用。

输出形状示例（示例源码仅展示接口，请替换为完整策略）：
{"name":"示例","description":"简短说明","params":{},"source":["function decide(state, profile) {","  return {move: 0, turn: 0, fire: false};","}"]}

## GPT

name 填 GPT。设计重视预测的全能型游戏对手。对敌人的连续位置做短时预测；在直射和有限反弹路线之间择优；开火前结合自己的预计移动排除危险回弹。优先处理近身炮弹威胁，卡墙时切换路径。为移动、射击、脱困分别使用有界计算，避免在没有可用射线时持续静止。

## Claude

name 填 Claude。设计重视生存、善用掩体的游戏对手。比较前进、短暂停留、倒车几个候选动作与来弹之间的短时安全距离；优先绕过拐角并在有视线时控制交战距离。在躲避和追击之间设置退出条件，确保危险消失后能主动移动。自行定义观察时间、保持距离等参数。

## DeepSeek

name 填 DeepSeek。设计几何解题型的游戏对手。分批搜索当前炮口、直射方向以及少量反弹候选角，沿折线路径比较命中距离、转向时间和自伤风险；隔墙时沿可达路点调整位置。缓存上一轮有希望的路线，并及时丢弃已失效目标。自行定义扫描范围、重算间隔等参数。

## Gemini

name 填 Gemini。设计侧翼机动与区域控制型的游戏对手。结合掩体结构、对手短时运动和附近炮弹选择可达的侧翼区域，在机动中寻找射击窗口；区分有效压制与可能伤到自己的回弹。使用短时目标锁定和脱困状态以减少来回抖动。用自己的参数控制机动、安全距离和压制时机。

## Qwen

name 填 Qwen。设计轻量巡航与突袭型的游戏对手。使用迷宫节点和下一路点保持运动，距离过近时侧移或倒车；遇到转瞬即逝的直射机会时开火，机会消失后继续巡航。用实际位移检测卡墙并改换节点，避免在两个点间重复折返。支持自己的巡航半径、节点停留和开火阈值等参数。
