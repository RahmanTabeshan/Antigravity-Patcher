<div align="center">

# 🎨 Antigravity Patcher

### Persian/Arabic Typography, Sizing, Line-Height & Bidirectional Layout Manager for **Antigravity**

<p>
  <a href="README.md"><img src="https://img.shields.io/badge/Language-Persian_(FA)-1e293b?style=for-the-badge" alt="Persian Version" /></a>
  &nbsp;
  <img src="https://img.shields.io/badge/English-Active-0ea5e9?style=for-the-badge" alt="English Active" />
  &nbsp;
  <a href="https://github.com/RahmanTabeshan/Antigravity-Patcher/releases/latest"><img src="https://img.shields.io/badge/Download-Portable_ZIP-22c55e?style=for-the-badge" alt="Download Portable ZIP" /></a>
</p>

<p>
  <img src="https://img.shields.io/badge/Version-v1.11.0-38bdf8?style=flat-square" alt="Version v1.11.0" />
  <img src="https://img.shields.io/badge/Node.js-22.12+-22c55e?style=flat-square&logo=node.js&logoColor=white" alt="Node.js 22.12+" />
  <img src="https://img.shields.io/badge/Platform-Windows%20x64%20(Region)%20%C2%B7%20macOS%2FLinux%20(Fonts)-64748b?style=flat-square" alt="Platforms: Windows x64 (Region Fix) · macOS/Linux (Fonts)" />
  <img src="https://img.shields.io/badge/License-MIT-f59e0b?style=flat-square" alt="License MIT" />
</p>

</div>

---

## ✨ Highlights

- 🎯 **Global Font + Scoped Chat Sizing:** Applies your chosen font across **Antigravity** (preserving code blocks, inline code, embedded editor, terminal, and icons), while limiting font size (`8px`–`72px`) and line height (`1.2`–`2.4`) strictly to the conversation window.
- ⚖️ **Live Font Weight Selection:** Preview and select available font weights (`Regular`, `Medium`, `SemiBold`, `Bold`) directly inside the live conversation preview.
- ↔️ **Split Conversation & Input Direction:** Choose `Default`, smart bidirectional `Auto (dir="auto")`, or `RTL` independently for the **conversation pane** and **chat input box**, keeping code blocks LTR.
- 🔄 **Update & Process Checks:** Automatically detects when a re-patch is needed, checks GitHub Releases for newer tool versions, and blocks patching while **Antigravity** is running.
- 🛡️ **Safe Backup & One-Click Restore:** Creates a backup prior to patching and supports restoring the original state at any time.
- 🌐 **Region Fix (Windows x64):** Automatically detects **Antigravity**, applies the change from the GUI, and lets you restore it when needed.

> [!IMPORTANT]
> **Note:** After every update of **Antigravity**, you need to re-run the patch.

---

## 🚀 Prerequisites & Quick Start

> [!NOTE]
> **Mandatory Prerequisite:** **[Node.js](https://nodejs.org/) v22.12 or higher** must be installed on your machine.

### 📦 Option 1: Portable Package ZIP

*No `npm install` or internet required during patching — required packages come pre-bundled.*

1. Install **Node.js 22.12+** on Windows. Node.js is a system prerequisite and is not included in the package.
2. Download the latest ZIP from [Releases](https://github.com/RahmanTabeshan/Antigravity-Patcher/releases/latest) and extract all files together.
3. Run `Antigravity Patcher.exe` from the extracted folder.
4. Choose the **Fonts & Appearance** or **Region Fix** tab. Close **Antigravity** before applying or restoring changes.

### 💻 Option 2: Run from Source

*If required dependencies are missing, the tool asks for your permission before installing them.*

```bash
git clone https://github.com/RahmanTabeshan/Antigravity-Patcher.git
cd Antigravity-Patcher
npm install   # optional (the tool asks before installing if missing)
npm run gui
```

> On Windows, you can also launch `Antigravity-Patcher.vbs` directly.

---

## 📖 GUI Usage Guides

### 1. Fonts & Appearance Tab (Font Patch)

<p align="center">
  <img src="docs/gui-preview.png" alt="Fonts and Appearance tab in Antigravity Patcher" width="840" />
</p>

1. Fully close **Antigravity** before patching or restoring (the status badge at the top should show **Closed** / `Antigravity بسته`).
2. If your installation was not auto-detected, click **Change Path (`تغییر مسیر`)** and enter the install folder or `app.asar` path.
3. Pick a font family from **Font Selection (`انتخاب فونت`)**. You can search fonts, open the bundled folder with **Fonts Folder (`پوشه فونت`)**, and reload added files with **Update (`به‌روزرسانی`)**.
4. Adjust **weight**, **conversation font size** (`8px`–`72px`), **line height** (`1.2`–`2.4`), and independent **conversation / chat input direction** (`Default`, `Auto`, or `RTL`) while checking the **Live Conversation Preview**.
5. Click **Apply & Save (`اعمال پچ و ذخیره`)** and confirm to apply the patch. Once active, use **Save Settings (`ذخیره تنظیمات`)** to change preferences, or **Update Patch (`به‌روزرسانی پچ`)** after an **Antigravity** update.
6. To revert all font changes, click **Restore Original (`بازگردانی نسخه اصلی`)** and confirm.

### 2. Region Fix Tab (Windows x64)

<p align="center">
  <img src="docs/gui-region-preview.png" alt="Region Fix tab in Antigravity Patcher" width="840" />
</p>

1. Switch to the **Region Fix (`رفع خطای Region`)** tab and ensure **Antigravity** and its background processes are completely closed.
2. Detection runs automatically. Use **Auto-Detect (`شناسایی خودکار`)** to re-scan, or **Change Path (`تغییر مسیر`)** to point to a custom Antigravity folder or `language_server.exe`.
3. When the badge shows **Ready (`آمادهٔ پچ`)**, click **Apply Region Patch (`اعمال پچ Region`)** and confirm in the inline bar. Reopen **Antigravity** once completed.
4. To revert the change later, close **Antigravity** and click **Restore Original (`بازگردانی نسخهٔ اصلی`)** to restore from the backup.

> [!NOTE]
> Use **Check Update (`بررسی آپدیت`)** in the header to check for newer releases. This tab targets **Windows x64** only and may need to be re-checked after updating **Antigravity**.

---

## 🔤 Bundled & Custom Fonts

All 8 bundled font families are free and open-source under the **SIL Open Font License 1.1**; each family ships its license at `fonts/<Family>/OFL.txt` (Sahel, Samim, and Shabnam also include `APACHE-2.0.txt` for their Latin glyph portions):

| Font | Available Weights | Style Notes |
| :--- | :--- | :--- |
| ⭐ **Vazirmatn** | `400, 500, 600, 700` | Clean, balanced standard for Persian UI & reading |
| **Estedad** | `400, 500, 600, 700` | Modern structured sans-serif |
| **IBMPlexSansArabic** | `400, 500, 600, 700` | Crisp, technical aesthetic pairing seamlessly with Latin text |
| **Mikhak** | `400, 500, 600, 700` | Contemporary geometric Persian UI design |
| **NotoSansArabic** | `400, 500, 600, 700` | Google's clean pan-script typography |
| **Sahel** | `400, 600, 700` | Friendly humanist feel for long conversations |
| **Samim** | `400, 500, 700` | Simple, warm UI sans-serif |
| **Shabnam** | `400, 500, 700` | Compact and legible at small sizes |

> 💡 To use your own licensed font, place its `.ttf` or `.otf` files inside `fonts/<FontName>/` and click **Update (`به‌روزرسانی`)** in the GUI.

---

<details>
<summary><b>⌨️ CLI Reference & Portable Packaging</b></summary>

<br />

```bash
# List bundled fonts and available weights
node src/cli/index.js --list

# Inspect patch status and running Antigravity process
node src/cli/index.js --status

# Apply font, weight, size, line-height, and auto bidirectional layout
node src/cli/index.js --font=Vazirmatn --weight=500 --size=15 --line-height=1.65 --rtl=auto --input-rtl=auto

# Restore original Antigravity state
node src/cli/index.js --restore

# Show version & full CLI help
node src/cli/index.js --version
node src/cli/index.js --help
```

### Testing & Building Portable ZIP

```bash
npm test
npm run build:portable
```

</details>

---

<div align="center">

Source code licensed under the [MIT License](LICENSE) · Bundled fonts licensed under **SIL OFL 1.1**

</div>
