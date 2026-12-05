# Uninstall Hub

> 扩展显示名：**Uninstall Hub**。UUID 仍保持 `appgrid-uninstaller-plus@lym.local`，用于覆盖升级，不影响使用。

GNOME Shell 应用网格的右键卸载扩展。替代只支持部分来源的
`appgrid-uninstall@i-soumya18.github.io`。

项目主页：<https://github.com/liyaomeng202114981-ops/appgrid-uninstaller-plus>

## 支持范围

- Flatpak（系统 / 用户）
- Snap
- APT / dpkg
- RPM / DNF
- AppImage（用户目录内的文件）
- Steam 游戏
- Wine 菜单项（直接卸载，或打开 Wine uninstaller）
- Chrome / Chromium Web App
- 手动 `.desktop` 启动器

## 行为

右键应用图标 → **Uninstall…** 打开确认框。

| 类型 | 卸载动作 |
| --- | --- |
| Flatpak | `flatpak uninstall`，可选删除应用数据 |
| Snap | `pkexec snap remove`，可选 `--purge` |
| APT | `pkexec apt-get remove -y --auto-remove` |
| RPM / DNF | 对应包管理器删除 |
| AppImage | 删菜单项；可选删除 AppImage 文件 |
| Steam | 打开 `steam://uninstall/<id>` |
| Wine | 能定位安装目录时直接删除；否则打开该前缀的 `wine uninstaller`；prefix 已丢失时只删菜单项 |
| Web App / 手动启动器 | 只删菜单项，保留文件 |
| 无法识别但有菜单项 | 询问后只删菜单项，保留文件 |
| 无法识别且无菜单项 | 打开 GNOME Software 搜索 |
| 核心系统应用 | 只显示警告，不允许卸载 |

核心桌面组件（GNOME Shell、Settings、Nautilus、Terminal、GDM 等）在
检测层直接标记为 protected。APT 的 `Essential: yes`、`Priority: required`
或核心包名单也会被拦截。

## 界面语言

界面菜单和对话框跟随系统语言：

- 简体中文（`zh_CN`）：右键菜单显示“卸载…”，确认框、进度和错误提示均为中文。
- 英文（`en` 或其他无翻译语言）：回退到英文原文。

翻译使用 GNOME Shell 标准 gettext 域：
`appgrid-uninstaller-plus@lym.local`，词典位于
`locale/zh_CN/LC_MESSAGES/appgrid-uninstaller-plus@lym.local.mo`。

注意：扩展管理器里显示的扩展名称来自 `metadata.json`，不经过 gettext，
所以列表项仍显示 “Uninstall Hub”。右键菜单和对话框会正常本地化。

## 安装（推荐）

一条命令：

```bash
curl -fsSL https://github.com/liyaomeng202114981-ops/appgrid-uninstaller-plus/releases/latest/download/install.sh | bash
```

它会从同一个 Release 下载 `uninstall-hub.zip`，安装到当前用户目录，并尝试启用扩展。

也可以先下载再执行，方便检查脚本：

```bash
curl -fL -o /tmp/uninstall-hub-install.sh https://github.com/liyaomeng202114981-ops/appgrid-uninstaller-plus/releases/latest/download/install.sh
less /tmp/uninstall-hub-install.sh
bash /tmp/uninstall-hub-install.sh
```

GNOME Shell 运行中不会扫描新安装的扩展。安装完成后如果右键菜单没有出现，请**注销并重新登录**，然后执行：

```bash
gnome-extensions enable appgrid-uninstaller-plus@lym.local
```

> Wayland 会话下不能只按 Alt+F2 输入 r 重启 Shell，必须注销/重新登录。

### 手动安装

从 [Releases](https://github.com/liyaomeng202114981-ops/appgrid-uninstaller-plus/releases) 下载 `uninstall-hub.zip`：

```bash
gnome-extensions install --force uninstall-hub.zip
```

或者手动复制目录：

```bash
mkdir -p ~/.local/share/gnome-shell/extensions
cp -r appgrid-uninstaller-plus ~/.local/share/gnome-shell/extensions/appgrid-uninstaller-plus@lym.local
```

### 从源码打包

需要 `gnome-extensions` 和 `make`：

```bash
git clone https://github.com/liyaomeng202114981-ops/appgrid-uninstaller-plus.git
cd appgrid-uninstaller-plus
make pack
# 产物：dist/uninstall-hub.zip
```

## 回滚

```bash
gnome-extensions disable appgrid-uninstaller-plus@lym.local
gnome-extensions enable appgrid-uninstall@i-soumya18.github.io
```

旧扩展没有删除，仍保留在磁盘上。

## 已验证

- GNOME Shell 50.1（Ubuntu 26.04）
- Flatpak 对话框：`Geary`，显示系统来源、包名、版本、删除数据开关
- APT 对话框：`gnome-text-editor`，显示包名、版本、安装大小
- Snap 对话框：`freecad`，显示版本和 purge 开关
- 真实右键菜单已出现 **Uninstall…**
- Flatpak 实际卸载/重装流程已跑通（测试应用已恢复）
- 菜单注入、取消、Escape 关闭均已验证
- 中文/英文 gettext 词典已编译并通过 GJS 查询验证

## Wine / WE-Proton 直接卸载

带 `X-WE-Proton-Prefix`（如 WE-Proton 桌面版）或普通 Wine 菜单项会先读 prefix 的
`system.reg` / `user.reg`，用 `DisplayName`、`StartupWMClass`、`DisplayIcon` 匹配
`CurrentVersion\Uninstall` 项：

- 能定位安装目录时：直接删除 `drive_c` 下的应用目录、菜单/桌面快捷方式、图标，
  再用该 prefix 的 Wine 执行 `reg delete` 清卸载项；
- 保留 `AppData`、文档、账号数据，不删除整个 prefix；
- 只接受 `drive_c` 下、且不是 `Windows`、`ProgramData`、`users`、`proton_shortcuts`
  或 `Program Files` 根目录的路径；
- 无法定位安装目录时回退到原来的 Wine 卸载器 GUI。
- prefix 已不存在时不再启动 Wine：只删除该应用组的菜单项和快捷方式，并清理空目录。
- 同一 `wine/Programs/<app>` 下的帮助、卸载等兄弟菜单项会一并删除，避免残留。

已知示例：biubiu 加速器（WE-Proton）的 `Uninstall` 项没有 `UninstallString`，
但 `DisplayIcon` 指向 `C:\Program Files (x86)\biubiu\biubiu.exe`，因此会直接删除
`.../pfx/drive_c/Program Files (x86)/biubiu` 及其快捷方式。

## 已知限制

- Snap/RPM/DNF/APT 删除需要 polkit 授权，会弹系统认证框。
- 只处理当前用户的桌面菜单；系统级菜单项删除需要 `pkexec`。
- AppImage 只删除用户目录内、且 desktop 文件指向的文件；系统目录不碰。
- 不替代发行版的包管理器，也不做“清理残留依赖”之外的系统修复。
- Flatpak 应用数据是否删除由确认框开关决定，默认不删。

## 许可证

本项目以 **GPL-2.0-or-later** 发布，见 [LICENSE](LICENSE)。
