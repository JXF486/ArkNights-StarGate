# 架构与原理

本文完整记录项目的技术设计、每一次失败尝试的原因，以及最终方案的取舍。对想理解
"为什么这样做"或想适配类似场景的读者，这是核心文档。

## 1. 问题背景

明日方舟 PC 客户端主界面的「罗德岛动态频道」是一个内嵌浏览器面板（`QCefView` /
`libcef.dll`，CEF 内核），加载：

```
https://ak-webview.hypergryph.com/page/communication-channel
```

目标：让该内嵌浏览器在正常显示频道页 5 秒后，切换为：

```
https://endfield.hypergryph.com/cloud   （云·终末地云游戏页面）
```

约束：不得修改游戏本体、不得泄露账号令牌、必须可逆。

## 2. 关键约束的发现过程（失败的尝试）

### 尝试 A：顶层重定向（失败）

最直觉的做法是在注入脚本里执行 `location.href = target`。实测：

- 频道页正常加载、注入生效（证明本地 MITM 与证书信任完全 OK）；
- 5 秒后跳转**没有发出任何网络请求**，游戏直接弹出「页面打开失败」。

结论：客户端 CEF 层对**非白名单 URL 的任何导航**做了拦截（游戏目录内存在签名的
`WebviewConfig.bin` / `HGUniWebUrlMapping.bin` 等 URL 规则配置，加密不可读）。

### 尝试 B：iframe 内嵌（失败）

改为在频道页里创建 `<iframe src="目标URL">`（子框架加载，貌似可以绕开顶层导航限制）。
实测：iframe 被创建（黑色背景可见），但**加载不到 1 秒就被取消**，游戏重载频道页，
再次注入、再次被取消——形成 4~5 秒一次的循环。

结论：子框架导航同样被 CEF 的导航拦截覆盖（OnBeforeBrowse 级别）。

### 尝试 C：cookie 标记 + 页面刷新（失败，两个竞态）

思路：注入脚本写标记 cookie 后 `location.reload()`；代理看到 cookie 就改发目标页面内容。

实测失败两次，日志揭露出两个隐蔽的坑：

1. **cookie 异步提交竞态**：`document.cookie` 的写入由 Chromium 网络服务异步提交，
   同一 JS 节拍内紧跟 `location.reload()`，刷新请求发出时 cookie 往往还没提交成功 →
   代理再次按"首次加载"注入，形成"无效刷新循环"。
2. **304 缓存再验证陷阱**：频道页响应带 `ETag` + `Cache-Control: max-age=0`，
   浏览器刷新会发条件请求；上游回 `304 Not Modified`（无 body），
   `onResponse` 里拿不到 HTML 也就无法注入；浏览器则复用了**缓存里的旧响应**
   （正是上一次注入的旧脚本）——"症状完全没变"的元凶。

### 最终方案 D：服务端拼装 + `document.write` 原地替换（成功）

一次性请求完成所有事情，彻底消除导航、刷新、cookie、缓存四个变量：

1. 内嵌浏览器请求频道页（白名单内、URL 不变）；
2. 本地注入代理**不转发**该请求，而是服务器端分别拉取：
   - 真实频道页 HTML（无条件请求，必得完整 200，无 304）；
   - 云·终末地页面 HTML（不携带任何游戏令牌）；
3. 把云页面 HTML 以 **JS 字符串**内嵌进频道页（`</` 转义为 `<\/`，防止提前闭合
   外层 `<script>`），拼装后一次性应答（`Cache-Control: no-store`，不再有缓存问题）；
4. 频道页正常渲染（满足"先正常访问 5 秒"）；
5. 5 秒后 `document.open(); document.write(payload); document.close();` ——
   **原地替换文档**：URL 不变、不产生任何导航、不刷新、不读 cookie；
6. 云页面自身的资源（scripts/css/接口）以普通资源请求加载，按路径形状
   `targetPath/*` 由代理转发到目标站点（真实频道页不存在这些路径，零冲突）。

对游戏客户端而言，内嵌浏览器始终停在白名单 URL 上，导航拦截从机制上无法触发。

## 3. 网络作用域（严格限域）

系统 PAC（`AutoConfigURL`）只把两个域名指向本地：

| 域名 | 去向 | 内容处理 |
| --- | --- | --- |
| `ak-webview.hypergryph.com` | 127.0.0.1:8888 注入代理 | 仅解密/处理「频道页」一个路径及目标站点相对资源 |
| `endfield.hypergryph.com` | 127.0.0.1:8889 纯加密隧道 | **不解密**，仅在正常使用中几乎不触发的观察通道 |
| 其他一切（游戏 API、登录、CDN、串流） | DIRECT | 完全不经过任何本地进程 |

对比"系统级全量代理"（如 Fiddler 默认行为），本方案把 MITM 暴露面压到最小。

## 4. 证书与信任

- 注入代理使用 `http-mitm-proxy` 自动生成**本机专用 CA**（CN=NodeMITMProxyCA），
  私钥只存在于本机 `.http-mitm-proxy/`（已在 .gitignore 中排除，永不上传）。
- CA 安装到**当前用户**的「受信任的根证书颁发机构」存储（无需管理员）。
- 游戏 CEF 内核在 Windows 上读取用户级根证书，实测信任通过。
- 回滚时按名称卸载该 CA；证书单独存在时不构成任何拦截能力（没有代理就无从使用）。

## 5. 自动回滚设计

`tunnel-watcher.js` 每 5 秒轮询游戏进程：

1. 一旦观察到 `injected.flag` 存在**且** `Arknights.exe` 从运行变为退出：
   - t0：删除 `AutoConfigURL`（此后全部直连）、停止注入代理（先 `tasklist` 校验 PID
     确实是 node.exe 再 kill，防 PID 复用误杀）；
   - t0+15s：停止 PAC 服务，卸载临时 CA（等待 certutil 完成、带 10 秒保险超时），
     清理标记，watcher 自行退出。
2. 备用触发：若观察到目标域名 CONNECT（在拼装模式下通常不会发生）且标记存在，同样回滚。

所有步骤写入 `watcher.log`，便于审计。

## 6. 可适配性

`config.json` 中的 `webviewHost / channelPath / targetOrigin / targetPath / delayMs /
gameProcess / 端口` 均为参数。理论上的同类场景（游戏内嵌浏览器 + 白名单导航限制 +
想展示另一个官方页面）可以复用同一机制，但请先自行确认合法性与合规性。

## 7. 目录结构

```
config.json           参数配置
inject-proxy.js       注入代理（127.0.0.1:8888，单页面 MITM + 服务端拼装）
pac-server.js         PAC 服务（127.0.0.1:8081，按 config 动态生成 PAC）
tunnel-watcher.js     加密隧道观察器 + 自动回滚编排（127.0.0.1:8889）
start.cmd             一键装填（起服务 + 装 CA + 设 PAC + 刷新）
setup.cmd             一次性安装（npm install + 桌面快捷方式）
cleanup.ps1           手动一键回滚
refresh-proxy.ps1     广播 WinINET 设置变更
create-shortcuts.ps1  生成桌面快捷方式
docs/                 架构 / 安全 / 能力边界文档
```