const {
  APP_VERSION,
  PATCH_SCHEMA_VERSION,
  MIN_FONT_SIZE,
  MAX_FONT_SIZE,
  MIN_LINE_HEIGHT,
  MAX_LINE_HEIGHT,
} = require('../core');

function parseArgs(argv) {
  const result = {
    restore: false,
    list: false,
    status: false,
    saveOnly: false,
    yes: false,
    useNpx: false,
    version: false,
    help: false,
    regionStatus: false,
    regionPatch: false,
    regionRestore: false,
    regionPath: null,
    font: null,
    weight: null,
    size: null,
    lineHeight: null,
    rtl: null,
    inputRtl: null,
    asar: null,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--restore') result.restore = true;
    else if (arg === '--list') result.list = true;
    else if (arg === '--status') result.status = true;
    else if (arg === '--save-only') result.saveOnly = true;
    else if (arg === '--yes' || arg === '-y') result.yes = true;
    else if (arg === '--use-npx') result.useNpx = true;
    else if (arg === '--region-status') result.regionStatus = true;
    else if (arg === '--region-patch') result.regionPatch = true;
    else if (arg === '--region-restore') result.regionRestore = true;
    else if (arg.startsWith('--region-path=')) result.regionPath = arg.slice('--region-path='.length);
    else if (arg === '--region-path' && i + 1 < argv.length) result.regionPath = argv[++i];
    else if (arg.startsWith('--rtl=')) result.rtl = arg.slice('--rtl='.length);
    else if (arg === '--rtl-auto') result.rtl = 'auto';
    else if (arg === '--rtl') result.rtl = true;
    else if (arg === '--no-rtl') result.rtl = false;
    else if (arg.startsWith('--input-rtl=')) result.inputRtl = arg.slice('--input-rtl='.length);
    else if (arg === '--input-rtl-auto') result.inputRtl = 'auto';
    else if (arg === '--input-rtl') result.inputRtl = true;
    else if (arg === '--no-input-rtl') result.inputRtl = false;
    else if (arg === '--version' || arg === '-v') result.version = true;
    else if (arg === '--help' || arg === '-h') result.help = true;
    else if (arg.startsWith('--font=')) result.font = arg.slice('--font='.length);
    else if (arg === '--font' && i + 1 < argv.length) result.font = argv[++i];
    else if (arg.startsWith('--weight=')) result.weight = arg.slice('--weight='.length);
    else if (arg === '--weight' && i + 1 < argv.length) result.weight = argv[++i];
    else if (arg.startsWith('--size=')) result.size = arg.slice('--size='.length);
    else if (arg === '--size' && i + 1 < argv.length) result.size = argv[++i];
    else if (arg.startsWith('--line-height=')) result.lineHeight = arg.slice('--line-height='.length);
    else if (arg === '--line-height' && i + 1 < argv.length) result.lineHeight = argv[++i];
    else if (arg.startsWith('--asar=')) result.asar = arg.slice('--asar='.length);
    else if (arg === '--asar' && i + 1 < argv.length) result.asar = argv[++i];
    else {
      throw new Error(`Invalid option: ${arg}`);
    }
  }

  return result;
}

function printHelp() {
  console.log(`Antigravity Patcher CLI v${APP_VERSION} (schema v${PATCH_SCHEMA_VERSION})

Font applies to the entire Antigravity UI; font size applies only to the conversation window.

Usage:
  node src/cli/index.js [options]

Options:
  --font=<name>     Select UI font family (default: saved config or Vazirmatn)
  --weight=<val>    Select font weight (e.g. 400, 500, 600, 700, medium, bold)
  --size=<px>          Conversation window font size between ${MIN_FONT_SIZE} and ${MAX_FONT_SIZE} (default: saved config or 15)
  --line-height=<num>  Conversation line-height between ${MIN_LINE_HEIGHT} and ${MAX_LINE_HEIGHT} (default: 1.65)
  --rtl / --rtl=auto   Conversation direction: RTL, auto (bidirectional), or --no-rtl
  --input-rtl / --input-rtl=auto  Chat input composer direction: RTL, auto, or --no-input-rtl
  --asar=<path>     Custom path to Antigravity app.asar
  --save-only       Update font-config.json only (without repacking app.asar); syncs fonts when patched
  --yes, -y         Auto-confirm installing @electron/asar locally if missing
  --use-npx         Run @electron/asar via npx without installing locally
  --restore         Restore original app.asar from app.asar.backup
  --region-status   Show Region Fix status for language_server.exe (Windows x64)
  --region-patch    Apply local Region Fix to language_server.exe
  --region-restore  Restore language_server.exe from .agybak backup
  --region-path=<p> Custom path to Antigravity folder or language_server.exe
  --list            List available font families in ./fonts
  --status          Show Antigravity path, patch status, and current config
  --version, -v     Show CLI & patch schema version
  --help, -h        Show this help message`);
}

module.exports = { parseArgs, printHelp };
