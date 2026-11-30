/**
 * dsh-cx-helper — 学习通（超星）刷课助手插件。
 *
 * 通过 CDP 控制一个独立的 Edge 实例（非默认 profile，避免 Edge 禁止默认配置开调试端口），
 * 自动：播视频（含分段视频等真正播完）、答视频中途弹题、做章节测验（字体加密→截图 OCR→LLM 作答→按错题改答案重提）、
 * 处理「章节未开放」锁定、多选题/判断题自动选。
 *
 * 工具：
 *   cx_prepare     启动专用 Edge（调试端口 9222）并打开学习通扫码登录页
 *   cx_check_login 检查专用浏览器是否已登录学习通
 *   cx_init_course 登录后抓取课程章节树（首次使用/换课）
 *   cx_start       后台开始刷课（phase: required | elective | both）
 *   cx_status      查看进度（日志尾部、已完成章节数、进程是否在跑）
 *   cx_stop        停止刷课
 */
import { defineTool } from '@deepseek-ai/dsh-tools'
import { spawn, execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)))
const SCRIPTS_DIR = path.join(PACKAGE_ROOT, 'scripts')
const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')

const DEFAULTS = {
  workDir: path.join(DSH_HOME, 'cx-helper'),
  pythonPath: process.env.DSH_CX_PYTHON || (process.platform === 'win32' ? 'python' : 'python3'),
  edgePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  cdpPort: 9222,
  loginUrl:
    'https://passport2.chaoxing.com/login',
  // 课程参数：留空，需要在 config.json 里按自己的课程填（见 README「配置」）
  courseId: '',
  clazzid: '',
  enc: '',
  cpi: '',
  checkChapterId: '',
  courseHomeUrl: '',
  llmBase: 'https://api.deepseek.com/v1',
  llmModel: 'deepseek-chat',
  llmKey: '',
}

function resolveConfig(config) {
  const c = { ...DEFAULTS, ...(config || {}) }
  // config.json 可覆盖（插件目录旁边或工作目录）
  const candidates = [path.join(c.workDir, 'config.json'), path.join(PACKAGE_ROOT, 'config.json')]
  for (const f of candidates) {
    try {
      if (fs.existsSync(f)) Object.assign(c, JSON.parse(fs.readFileSync(f, 'utf8')))
    } catch { /* ignore */ }
  }
  c.workDir = process.env.DSH_CX_WORKDIR || c.workDir
  c.cdpPort = Number(process.env.DSH_CX_CDP_PORT || c.cdpPort) || 9222
  c.pythonPath = process.env.DSH_CX_PYTHON || c.pythonPath
  c.edgePath = process.env.DSH_CX_EDGE || c.edgePath
  c.llmKey = process.env.DSH_CX_LLM_KEY || c.llmKey || ''
  c.llmBase = process.env.DSH_CX_LLM_BASE || c.llmBase
  c.llmModel = process.env.DSH_CX_LLM_MODEL || c.llmModel
  return c
}

function ensureWorkDir(c) {
  fs.mkdirSync(c.workDir, { recursive: true, mode: 0o755 })
  return c.workDir
}

function scriptEnv(c) {
  return {
    ...process.env,
    DSH_CX_WORKDIR: c.workDir,
    DSH_CX_CDP_PORT: String(c.cdpPort),
    DSH_CX_OCR: path.join(SCRIPTS_DIR, 'ocr.ps1'),
    DSH_CX_LLM_KEY: c.llmKey,
    DSH_CX_LLM_BASE: c.llmBase,
    DSH_CX_LLM_MODEL: c.llmModel,
    DSH_CX_COURSE_ID: String(c.courseId),
    DSH_CX_CLAZZID: String(c.clazzid),
    DSH_CX_ENC: String(c.enc),
    DSH_CX_CPI: String(c.cpi),
    DSH_CX_CHECK_URL:
      `https://mooc1-3.chaoxing.com/mooc-ans/mycourse/studentstudy?chapterId=${c.checkChapterId}` +
      `&courseId=${c.courseId}&clazzid=${c.clazzid}&enc=${c.enc}`,
    DSH_CX_COURSE_HOME: c.courseHomeUrl,
    DSH_CX_LOGIN_URL: c.loginUrl,
  }
}

/** 同步跑一个 python 脚本，返回 {code, out} */
function runPython(c, script, args = [], timeoutMs = 120000) {
  return new Promise((resolve) => {
    const child = spawn(c.pythonPath, ['-u', path.join(SCRIPTS_DIR, script), ...args], {
      cwd: c.workDir,
      env: scriptEnv(c),
      windowsHide: true,
    })
    let out = ''
    let err = ''
    const timer = setTimeout(() => { try { child.kill() } catch { /* ignore */ } }, timeoutMs)
    child.stdout.on('data', (d) => { out += d.toString() })
    child.stderr.on('data', (d) => { err += d.toString() })
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, out: '', err: String(e) }) })
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, out: out.trim(), err: err.trim() }) })
  })
}

function cdpUp(c) {
  return new Promise((resolve) => {
    const url = `http://127.0.0.1:${c.cdpPort}/json/version`
    const req = (globalThis.fetch ? fetch(url, { signal: AbortSignal.timeout(2500) }) : Promise.reject('no fetch'))
    req.then((r) => r.ok ? resolve(true) : resolve(false)).catch(() => resolve(false))
  })
}

function pidAlive(pid) {
  if (!pid) return false
  try { process.kill(pid, 0); return true } catch { return false }
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return fallback }
}

function tail(file, n = 30) {
  try {
    const lines = fs.readFileSync(file, 'utf8').split('\n')
    return lines.filter((x) => x.trim()).slice(-n).join('\n')
  } catch { return '' }
}

function textResult(text) {
  return { content: [{ type: 'text', text }] }
}

export const name = 'dsh-cx-helper'
export const inject = ['tools']

export function apply(ctx, config) {
  const c = resolveConfig(config)

  // ---------- 1) 启动专用浏览器 ----------
  ctx.tools.register(defineTool({
    name: 'cx_prepare',
    description:
      '启动/确认「学习通刷课专用浏览器」：独立 Edge profile（不受默认 profile 的调试端口限制）+ 调试端口 9222，' +
      '并打开学习通扫码登录页。首次使用、或提示登录过期时调用。启动后请让用户在窗口里用手机学习通扫码登录。',
    parameters: {
      edgePath: { type: 'string', description: '可选。msedge.exe 的路径，默认 C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' },
    },
    output: { schema: { type: 'json' }, render: (_a, v) => textResult(v.message) },
    async execute(args) {
      if (args && args.edgePath) c.edgePath = String(args.edgePath)
      ensureWorkDir(c)
      const up = await cdpUp(c)
      if (!up) {
        try {
          fs.mkdirSync(c.workDir, { recursive: true })
        } catch { /* ignore */ }
        const child = spawn(c.edgePath, [
          `--user-data-dir=${path.join(c.workDir, 'edge-profile')}`,
          `--remote-debugging-port=${c.cdpPort}`,
          '--no-first-run',
          '--no-default-browser-check',
          c.loginUrl,
        ], { detached: true, stdio: 'ignore', windowsHide: false })
        child.unref()
        for (let i = 0; i < 40; i++) {
          await new Promise((r) => setTimeout(r, 1000))
          if (await cdpUp(c)) break
        }
      }
      const ok = await cdpUp(c)
      return {
        ok,
        cdpPort: c.cdpPort,
        message: ok
          ? `专用浏览器已就绪（调试端口 ${c.cdpPort}）。如果窗口停在「用户登录」页，请用手机学习通扫码登录，扫完用 cx_check_login 确认。`
          : '浏览器启动失败：请确认 Edge 路径，必要时把 edgePath 传进来（cx_prepare {"edgePath": "..."}）。',
      }
    },
  }))

  // ---------- 2) 登录检查 ----------
  ctx.tools.register(defineTool({
    name: 'cx_check_login',
    description: '检查「学习通刷课专用浏览器」当前是否已登录学习通。返回 OK 或 NEED_LOGIN（需要扫码）。',
    parameters: {},
    output: { schema: { type: 'json' }, render: (_a, v) => textResult(v.message) },
    async execute() {
      if (!(await cdpUp(c))) {
        return { ok: false, needLogin: false, message: '专用浏览器没在跑，先调用 cx_prepare。' }
      }
      if (!c.checkChapterId) {
        return { ok: false, needLogin: false, message: '还没有配置课程：先在 config.json 里填 checkChapterId 等参数。' }
      }
      const r = await runPython(c, 'check_login_state.py', [], 120000)
      const out = (r.out || r.err || '').split('\n').filter(Boolean).pop() || ''
      const ok = /^OK\|/.test(out)
      const needLogin = out.includes('NEED_LOGIN')
      return {
        ok,
        needLogin,
        raw: out,
        message: ok
          ? '已登录：' + out.slice(3, 80)
          : needLogin
            ? '未登录：请在专用浏览器窗口里用手机学习通扫码（或账号密码登录），然后再说一声。'
            : '登录检查异常：' + out.slice(0, 120),
      }
    },
  }))

  // ---------- 3) 抓课程章节 ----------
  ctx.tools.register(defineTool({
    name: 'cx_init_course',
    description: '登录后抓取当前课程的章节树，写入工作目录 chapters_raw.json（首次使用或换课时调用一次）。',
    parameters: {},
    output: { schema: { type: 'json' }, render: (_a, v) => textResult(v.message) },
    async execute() {
      if (!c.courseHomeUrl) {
        return {
          ok: false,
          message:
            '还没有配置课程：请在工作目录放 config.json，填 courseId/clazzid/enc/cpi/courseHomeUrl/checkChapterId（从浏览器里课程页 URL 抄），再运行 cx_init_course。',
        }
      }
      const r = await runPython(c, 'init_course.py', [], 180000)
      const out = (r.out || r.err || '').trim()
      const ok = out.startsWith('OK ')
      return { ok, raw: out, message: ok ? '章节树已抓取：' + out : '抓取失败：' + out.slice(0, 200) }
    },
  }))

  // ---------- 4) 开始刷课 ----------
  ctx.tools.register(defineTool({
    name: 'cx_start',
    description:
      '后台开始自动刷课。phase: required=只刷必修、elective=只刷选修、both=都刷。会做视频+弹题+章节测验，遇到锁定章节自动等待重试。',
    parameters: {
      phase: { type: 'string', enum: ['required', 'elective', 'both'], description: '刷哪部分，默认 required' },
      maxHours: { type: 'number', description: '最长运行小时数，默认 24' },
    },
    output: { schema: { type: 'json' }, render: (_a, v) => textResult(v.message) },
    async execute(args) {
      ensureWorkDir(c)
      const pidFile = path.join(c.workDir, 'watch.pid')
      const oldPid = Number(readJson(pidFile, 0)) || Number(fs.existsSync(pidFile) ? fs.readFileSync(pidFile, 'utf8').trim() : 0)
      if (pidAlive(oldPid)) {
        return { ok: false, message: `已经在跑了（pid ${oldPid}）。用 cx_status 看进度，或先 cx_stop。` }
      }
      if (!fs.existsSync(path.join(c.workDir, 'chapters_raw.json'))) {
        return { ok: false, message: '还没有章节数据：先登录（cx_prepare + 扫码）再运行 cx_init_course。' }
      }
      const phase = ['required', 'elective', 'both'].includes(args?.phase) ? args.phase : 'required'
      const maxHours = Number(args?.maxHours) > 0 ? Number(args.maxHours) : 24
      const stdout = fs.openSync(path.join(c.workDir, 'stdout.log'), 'a')
      const stderr = fs.openSync(path.join(c.workDir, 'stderr.log'), 'a')
      const child = spawn(c.pythonPath, [
        '-u', path.join(SCRIPTS_DIR, 'course_watch.py'),
        '--phase', phase, '--slow', '--max-hours', String(maxHours),
      ], {
        cwd: c.workDir,
        env: scriptEnv(c),
        detached: true,
        windowsHide: true,
        stdio: ['ignore', stdout, stderr],
      })
      fs.writeFileSync(pidFile, String(child.pid))
      child.unref()
      return {
        ok: true,
        pid: child.pid,
        message: `已开始刷课（pid ${child.pid}，phase=${phase}，最多 ${maxHours} 小时）。用 cx_status 查进度；工作目录：${c.workDir}`,
      }
    },
  }))

  // ---------- 5) 查看进度 ----------
  ctx.tools.register(defineTool({
    name: 'cx_status',
    description: '查看刷课进度：是否在跑、最近日志、已完成章节数（必修/选修）、失败记录。',
    parameters: {},
    output: { schema: { type: 'json' }, render: (_a, v) => textResult(v.message) },
    async execute() {
      const pidFile = path.join(c.workDir, 'watch.pid')
      let pid = 0
      try { pid = Number(fs.readFileSync(pidFile, 'utf8').trim()) || 0 } catch { pid = 0 }
      const alive = pidAlive(pid)
      const st = readJson(path.join(c.workDir, 'state.json'), { required_done: [], elective_done: [], failed: [] })
      const logTail = tail(path.join(c.workDir, 'run.log'), 12)
      const req = (st.required_done || []).length
      const elec = (st.elective_done || []).length
      const failed = (st.failed || []).length
      const lines = [
        `进程：${alive ? `运行中 (pid ${pid})` : '未运行'}`,
        `必修已完成章节：${req}；选修已完成章节：${elec}；失败记录：${failed}`,
        logTail ? `\n最近日志：\n${logTail}` : '\n（还没有日志）',
      ]
      return { alive, pid, requiredDone: req, electiveDone: elec, failed, logTail, message: lines.join('\n') }
    },
  }))

  // ---------- 6) 停止 ----------
  ctx.tools.register(defineTool({
    name: 'cx_stop',
    description: '停止正在运行的刷课进程。',
    parameters: {},
    output: { schema: { type: 'json' }, render: (_a, v) => textResult(v.message) },
    async execute() {
      const pidFile = path.join(c.workDir, 'watch.pid')
      let pid = 0
      try { pid = Number(fs.readFileSync(pidFile, 'utf8').trim()) || 0 } catch { pid = 0 }
      if (!pid || !pidAlive(pid)) return { ok: true, message: '当前没有在跑的刷课进程。' }
      try {
        if (process.platform === 'win32') execFile('taskkill', ['/PID', String(pid), '/T', '/F'])
        else process.kill(-pid, 'SIGTERM')
      } catch (e) {
        return { ok: false, message: '停止失败：' + String(e) }
      }
      return { ok: true, message: `已停止刷课（pid ${pid}）。` }
    },
  }))
}
