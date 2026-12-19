<div align="center">

# 🎨 Antigravity Patcher

### مدیریت هوشمند فونت‌های فارسی، اندازه، فاصله خطوط و راست‌چین در **Antigravity**

<p>
  <img src="https://img.shields.io/badge/Persian_(FA)-Active-0ea5e9?style=for-the-badge" alt="Persian Active" />
  &nbsp;
  <a href="README.en.md"><img src="https://img.shields.io/badge/Language-English-1e293b?style=for-the-badge" alt="English Version" /></a>
  &nbsp;
  <a href="https://github.com/RahmanTabeshan/Antigravity-Patcher/releases/latest"><img src="https://img.shields.io/badge/Download-Portable_ZIP-22c55e?style=for-the-badge" alt="Download Portable ZIP" /></a>
</p>

<p>
  <img src="https://img.shields.io/badge/Version-v1.11.0-38bdf8?style=flat-square" alt="Version v1.11.0" />
  <img src="https://img.shields.io/badge/Node.js-22.12+-22c55e?style=flat-square&logo=node.js&logoColor=white" alt="Node.js 22.12+" />
  <img src="https://img.shields.io/badge/Platform-Windows%20x64%20(Region)%20%C2%B7%20macOS%2FLinux%20(Fonts)-64748b?style=flat-square" alt="Platforms: Windows x64 (Region Fix) · macOS/Linux (Fonts)" />
  <img src="https://img.shields.io/badge/License-MIT-f59e0b?style=flat-square" alt="License MIT" />
</p>

<br />

<img src="docs/gui-preview.png" alt="نمای رابط کاربری Antigravity Patcher" width="880" />

</div>

---

<div dir="rtl" align="right">

## ✨ امکانات کلیدی

- 🎯 **فونت سراسری + تنظیم اختصاصی گفتگو:** فونت انتخابی روی کل **Antigravity** اعمال می‌شود (بجز کد، ترمینال، ویرایشگر و آیکون‌ها)، اما اندازه (<code dir="ltr">8px</code> تا <code dir="ltr">72px</code>) و فاصله خط (<code dir="ltr">1.2</code> تا <code dir="ltr">2.4</code>) فقط روی پنجره گفتگو اعمال می‌شوند.
- ⚖️ **پیش‌نمایش و انتخاب زنده وزن:** نمایش و انتخاب وزن‌های واقعی (<code dir="ltr">Regular</code>، <code dir="ltr">Medium</code>، <code dir="ltr">SemiBold</code>، <code dir="ltr">Bold</code>) به‌صورت زنده داخل پیش‌نمایش گفتگو.
- ↔️ **جهت‌دهی جداگانه گفتگو و کادر چت:** انتخاب مستقل `پیش‌فرض`، `خودکار` یا <code dir="ltr">RTL</code> برای پنجره گفتگو و کادر تایپ چت، در حالی که کدها همیشه چپ‌چین می‌مانند.
- 🔄 **بررسی آپدیت و وضعیت اجرا:** تشخیص خودکار نیاز به پچ مجدد، بررسی نسخه جدید از <bdi dir="ltr">GitHub Releases</bdi> و جلوگیری از پچ هنگام باز بودن **Antigravity**.
- 🛡️ **پشتیبان‌گیری و بازگردانی (Restore):** ذخیره نسخه پشتیبان پیش از اعمال پچ و بازگردانی یک‌کلیکی به حالت اولیه.
- 🌐 **رفع خطای Region (ویندوز x64):** شناسایی خودکار **Antigravity**، اعمال تغییر و امکان بازگردانی آن از رابط گرافیکی.

</div>

> [!IMPORTANT]
> <p dir="rtl" align="right"><strong>توجه:</strong> پس از هر بار به‌روزرسانی <strong>Antigravity</strong>، باید دوباره پچ را اجرا کنید.</p>

---

<div dir="rtl" align="right">

## 🚀 پیش‌نیاز و اجرای سریع

</div>

> [!NOTE]
> <p dir="rtl" align="right"><strong>پیش‌نیاز اجباری:</strong> برای اجرای این ابزار باید <a href="https://nodejs.org/"><bdi dir="ltr">Node.js</bdi></a> (نسخه <bdi dir="ltr">22.12</bdi> یا بالاتر) روی سیستم شما نصب باشد.</p>

<div dir="rtl" align="right">

### 📦 اجرای نسخه آماده (<bdi dir="ltr">Portable ZIP</bdi>)

*بدون نیاز به <code dir="ltr">npm install</code> یا اینترنت — همه پکیج‌های مورد نیاز از قبل آماده است.*

1. <code dir="ltr">Node.js 22.12+</code> را روی ویندوز نصب کنید؛ Node همراه فایل‌های برنامه نیست.
2. فایل ZIP نسخهٔ جدید را از [بخش Releases](https://github.com/RahmanTabeshan/Antigravity-Patcher/releases/latest) دانلود و تمام محتویات آن را با هم استخراج کنید.
3. فایل <code dir="ltr">Antigravity Patcher.exe</code> را از پوشهٔ استخراج‌شده اجرا کنید.
4. از تب‌های «فونت و ظاهر» و «رفع خطای Region» برای انتخاب عملیات استفاده کنید. پیش از اعمال تغییرات، **Antigravity** را ببندید.

### 💻 روش ۲: اجرا از سورس گیت‌هاب

*در صورت نصب نبودن پکیج مورد نیاز، برنامه قبل از پچ از شما اجازه نصب می‌گیرد.*

</div>

<div dir="ltr" align="left">

```bash
git clone https://github.com/RahmanTabeshan/Antigravity-Patcher.git
cd Antigravity-Patcher
npm install
npm run gui
```

</div>

<div dir="rtl" align="right">

<p dir="rtl" align="right">💡 اگر فایل اجرایی را اجرا نمی‌کنید، در ویندوز می‌توانید فایل <code dir="ltr">Antigravity-Patcher.vbs</code> را باز کنید.</p>

</div>

---

<div dir="rtl" align="right">

## 🔤 فونت‌های همراه و افزودن فونت دلخواه

همه ۸ خانواده فونت موجود تحت لایسنس آزاد **SIL Open Font License 1.1** هستند و فایل لایسنس هر خانواده در مسیر <code dir="ltr">fonts/&lt;Family&gt;/OFL.txt</code> همراه بسته است (برای بخش‌های لاتین Sahel، Samim و Shabnam فایل <code dir="ltr">APACHE-2.0.txt</code> نیز قرار دارد):

<table dir="rtl" width="100%">
  <thead>
    <tr>
      <th align="right">فونت</th>
      <th align="right">وزن‌های موجود</th>
      <th align="right">سبک و کاربرد</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td align="right">⭐ <b>Vazirmatn</b></td>
      <td align="right"><code dir="ltr">400, 500, 600, 700</code></td>
      <td align="right">خوانا، استاندارد و متعادل برای رابط کاربری</td>
    </tr>
    <tr>
      <td align="right"><b>Estedad</b></td>
      <td align="right"><code dir="ltr">400, 500, 600, 700</code></td>
      <td align="right">مدرن و منظم برای متن و گفتگو</td>
    </tr>
    <tr>
      <td align="right"><b>IBMPlexSansArabic</b></td>
      <td align="right"><code dir="ltr">400, 500, 600, 700</code></td>
      <td align="right">ساختارمند، دقیق و هماهنگ با متون انگلیسی</td>
    </tr>
    <tr>
      <td align="right"><b>Mikhak</b></td>
      <td align="right"><code dir="ltr">400, 500, 600, 700</code></td>
      <td align="right">هندسی و معاصر برای متون فارسی</td>
    </tr>
    <tr>
      <td align="right"><b>NotoSansArabic</b></td>
      <td align="right"><code dir="ltr">400, 500, 600, 700</code></td>
      <td align="right">استاندارد بین‌المللی گوگل</td>
    </tr>
    <tr>
      <td align="right"><b>Sahel</b></td>
      <td align="right"><code dir="ltr">400, 600, 700</code></td>
      <td align="right">نرم و دوستانه برای مطالعه طولانی</td>
    </tr>
    <tr>
      <td align="right"><b>Samim</b></td>
      <td align="right"><code dir="ltr">400, 500, 700</code></td>
      <td align="right">ساده و روان با خوانایی بالا</td>
    </tr>
    <tr>
      <td align="right"><b>Shabnam</b></td>
      <td align="right"><code dir="ltr">400, 500, 700</code></td>
      <td align="right">جمع‌وجور و شفاف در اندازه‌های کوچک</td>
    </tr>
  </tbody>
</table>

<br />

<p dir="rtl" align="right">💡 برای افزودن فونت دلخواه (مثلاً فونت دارای لایسنس شخصی)، فایل‌های <code dir="ltr">.ttf</code> یا <code dir="ltr">.otf</code> را داخل مسیر <code dir="ltr">fonts/&lt;FontName&gt;/</code> بگذارید و در رابط کاربری دکمه <strong>«به‌روزرسانی»</strong> را بزنید.</p>

</div>

---

<details dir="rtl">
<summary><b>⌨️ راهنمای خط فرمان (CLI) و ساخت بسته Portable</b></summary>

<br />

<div dir="ltr" align="left">

```bash
# List available fonts & weights
node font-patcher.js --list

# Check patch status & whether Antigravity is running
node font-patcher.js --status

# Apply font, weight, size, line-height & auto direction
node font-patcher.js --font=Vazirmatn --weight=500 --size=15 --line-height=1.65 --rtl=auto --input-rtl=auto

# Restore original Antigravity state
node font-patcher.js --restore

# Show version & full CLI help
node font-patcher.js --version
node font-patcher.js --help
```

</div>

<p dir="rtl" align="right"><strong>ساخت بسته آماده و اجرای تست‌ها:</strong></p>

<div dir="ltr" align="left">

```bash
npm test
npm run build:portable
```

</div>

</details>

---

<div align="center">

کد منبع تحت لایسنس [MIT](LICENSE) منتشر شده است · فونت‌های همراه دارای لایسنس **SIL OFL 1.1** هستند

</div>
