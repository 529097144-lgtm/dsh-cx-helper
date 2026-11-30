# dsh-cx-helper

> 在 **DeepSeek Harness** 里用浏览器自动化辅助完成学习通（超星）网课：
> 自动播视频（分段视频播到真正结束）、自动答**视频中途弹题**、自动做**章节测验**
> （加密字体页面截图 OCR + 大模型作答 + 按 ✓/✗ 改答案重提）、遇到「章节未开放」
> 按课程顺序等待，解锁后继续。

> ⚠️ **免责声明**：本项目仅用于**个人学习流程的自动化辅助**（例如减少重复点击、帮助
> 记录学习进度）。使用者应自行遵守学习通/学校的用户协议与学术规范；公开课平台通常
> 禁止自动化刷课，使用本项目可能导致**学习记录被判无效或账号受限**，风险由使用者自负。
> 作者不提供、不内置任何课程内容，也不对使用后果承担责任。请勿将本项目用于代刷、
> 买卖学分等违规用途。

---

## 一、前置要求

| 依赖 | 说明 |
|---|---|
| Windows 10/11 | OCR 使用 Windows 自带 WinRT 中文 OCR |
| Microsoft Edge | 插件会开一个**独立 profile** 的专用浏览器窗口（默认 profile 不允许开调试端口） |
| Python 3.10+ | 安装时勾选 **Add Python to PATH**；**无需 pip 安装任何第三方包**（内置极简 WebSocket 客户端） |
| 大模型 API Key | 用于答弹题/章节测验；OpenAI 兼容接口（默认 DeepSeek，可换其它兼容网关） |

## 二、安装

```bash
git clone <本仓库地址> dsh-cx-helper
# 二选一：
# 1) DSH 图形界面：插件 → 添加插件 → 选择该目录
# 2) 命令行：dsh plugin --profile web add link:<该目录绝对路径>
```

重载 DSH 后，工具列表出现：`cx_prepare` / `cx_check_login` / `cx_init_course` /
`cx_start` / `cx_status` / `cx_stop`。

## 三、使用（5 步）

1. `cx_prepare` — 启动专用浏览器（工作目录下 `edge-profile`，调试端口 9222），打开学习通登录页。
2. 在专用窗口里用**手机学习通 App 扫码**（或账号密码）登录。
3. `cx_check_login` — 返回 OK。
4. `cx_init_course` — 抓取课程章节树（写 `chapters_raw.json`）。
5. `cx_start` — 开始刷课；`cx_status` 查进度，`cx_stop` 停止。

工作目录默认 `%USERPROFILE%\.dsh\cx-helper`。

## 四、配置

在**工作目录**放 `config.json`（或把 `config.json.example` 复制改名）：

```json
{
  "pythonPath": "python",
  "edgePath": "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "cdpPort": 9222,
  "courseId": "<课程ID>",
  "clazzid": "<班级ID>",
  "enc": "<课程 URL 里的 enc>",
  "cpi": "<课程 URL 里的 cpi>",
  "checkChapterId": "<任意一个可打开章节的 chapterId>",
  "courseHomeUrl": "https://mooc1-3.chaoxing.com/mycourse/studentcourse?courseId=<课程ID>&cpi=<cpi>&clazzid=<clazzid>&enc=<enc>",
  "llmBase": "https://api.deepseek.com/v1",
  "llmModel": "deepseek-chat",
  "llmKey": "<你的 API Key>"
}
```

**参数怎么拿**：登录后浏览器里打开课程 → 进「章节」页，地址栏形如
`.../mycourse/studentcourse?courseId=...&clazzid=...&enc=...&cpi=...`，
把这些值抄进 config.json；`checkChapterId` 随便点开一节，地址里 `chapterId=` 后面那串。

> 建议用环境变量 `DSH_CX_LLM_KEY` 提供 Key，避免明文进仓库/磁盘。

## 五、工具一览

| 工具 | 作用 |
|---|---|
| `cx_prepare` | 启动专用 Edge + 打开扫码登录页 |
| `cx_check_login` | 检查登录态（OK / NEED_LOGIN） |
| `cx_init_course` | 抓课程章节树 |
| `cx_start` | 后台刷课（`phase`: required/elective/both；`maxHours`） |
| `cx_status` | 进程、已完成章节数、最近日志 |
| `cx_stop` | 停止 |

每节流程：播视频（中途弹题自动作答）→ 章节测验（OCR+LLM，错了按对错标记改答案重提）
→ 下一节；章节未开放时每 3 分钟探测，解锁即继续；节间停顿 30 秒模拟真人节奏。

## 六、已知限制

- 专用浏览器窗口**不能关**：登录态是会话级 cookie，关了要重新扫码。
- 章节是否开放由**课程设置**决定，工具只能等待，不能绕过。
- 视频任务点要求观看 ≥90%，脚本会等分段视频真正播完。
- 弹题/测验依赖大模型答中文题，冷门题可能答错；脚本会自纠错重试，仍失败会记入
  `state.json` 的 failed 并继续下一节。
- 多终端同时登录可能被平台判「异常学习」，建议刷课时手机端退出该课程。

## 七、开发

```
index.js          # DSH 插件入口：注册工具，调起 Python 脚本
scripts/
  cdp.py          # CDP 客户端
  minws.py        # 内置极简 WebSocket（免第三方依赖）
  course_watch.py # 刷课主循环
  videoquiz.py    # 视频弹题
  quiz_web.py     # 章节测验（OCR/点击）
  quiz_smart.py   # 测验自纠错
  llm.py          # 大模型接口
  check_login_state.py / init_course.py
  ocr.ps1         # Windows WinRT OCR
```

MIT License.
