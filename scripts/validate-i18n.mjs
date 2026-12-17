import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve('.');
const CATALOGS_DIR = path.join(ROOT, 'src/shared/i18n/catalogs');
const PRIVACY_EN_PATH = path.join(ROOT, 'PRIVACY_POLICY.md');
const PRIVACY_I18N_DIR = path.join(ROOT, 'docs/privacy');

const SUPPORTED_LOCALE_CODES = [
  'en',
  'es',
  'pt-BR',
  'pt-PT',
  'fr',
  'de',
  'it',
  'nl',
  'pl',
  'tr',
  'ru',
  'uk',
  'ja',
  'ko',
  'zh-CN',
  'zh-TW',
  'vi',
  'id',
  'hi',
  'ar',
  'he',
];

const CATALOG_FILES = [
  'manifest.json',
  'common.json',
  'popup.json',
  'dashboard.json',
  'guide.json',
  'content.json',
  'website.json',
];

const FORBIDDEN_COMPLIANCE_PATTERNS = [
  /\b100%\s*local\b/i,
  /\bno\s+data\s+sent\s+anywhere\b/i,
];

function checkCompliance(text) {
  for (const re of FORBIDDEN_COMPLIANCE_PATTERNS) {
    if (re.test(text)) return String(re);
  }
  const stripped = text
    .replace(/\bnot\s+open[- ]source\b/gi, '')
    .replace(/\bopen[- ]source\s+(?:runtime\s+)?(?:libraries|library|attributions|components|dependencies)\b/gi, '')
    .replace(/&\s*open[- ]source\s+attributions\b/gi, '');
  if (/\bopen[- ]source\b/i.test(stripped)) {
    return '/\\bopen[- ]source\\b/i';
  }
  return null;
}

const REQUIRED_PRIVACY_IDENTIFIERS = [
  'stefano.maria.salvatore@gmail.com',
  'chrome.storage.local',
  'IndexedDB',
  'localStorage',
  'ytai_ui_theme',
  'ytai_ui_lang',
  'picalu_site_theme',
  'picalu_site_lang',
  'https://picalu.app',
  'https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement',
  'https://policies.google.com/privacy',
  'https://discord.com/privacy',
  'https://huggingface.co/privacy',
  'https://www.garanteprivacy.it',
];

function extractPlaceholders(text) {
  const matches = text.match(/\{[a-zA-Z0-9_]+\}/g) ?? [];
  return [...new Set(matches)].sort();
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function countH2Headings(markdown) {
  return markdown
    .replace(/\r\n/g, '\n')
    .split('\n')
    .filter((line) => line.trim().startsWith('## ')).length;
}

const args = process.argv.slice(2);
const localeArg = args.find((a) => a.startsWith('--locale='))?.split('=')[1];
const targetLocales = localeArg ? [localeArg] : SUPPORTED_LOCALE_CODES;

if (localeArg && !SUPPORTED_LOCALE_CODES.includes(localeArg)) {
  console.error(`[validate-i18n] Unsupported --locale=${localeArg}`);
  process.exit(1);
}

const errors = [];

const enCatalogs = new Map();
for (const filename of CATALOG_FILES) {
  const enPath = path.join(CATALOGS_DIR, 'en', filename);
  if (!fs.existsSync(enPath)) {
    errors.push(`Missing canonical English catalog: ${enPath}`);
    continue;
  }
  enCatalogs.set(filename, readJson(enPath));
}

if (!fs.existsSync(PRIVACY_EN_PATH)) {
  errors.push(`Missing canonical ${PRIVACY_EN_PATH}`);
}
const enPrivacyRaw = fs.existsSync(PRIVACY_EN_PATH) ? fs.readFileSync(PRIVACY_EN_PATH, 'utf8') : '';
const enPrivacyHeadingCount = countH2Headings(enPrivacyRaw);

for (const locale of targetLocales) {
  const localeDir = path.join(CATALOGS_DIR, locale);
  if (!fs.existsSync(localeDir)) {
    errors.push(`[${locale}] Missing catalog directory: ${path.relative(ROOT, localeDir)}`);
    continue;
  }

  for (const filename of CATALOG_FILES) {
    const enObj = enCatalogs.get(filename);
    if (!enObj) continue;

    const filePath = path.join(localeDir, filename);
    if (!fs.existsSync(filePath)) {
      errors.push(`[${locale}] Missing file ${path.relative(ROOT, filePath)}`);
      continue;
    }

    let obj;
    try {
      obj = readJson(filePath);
    } catch (err) {
      errors.push(`[${locale}] Invalid JSON in ${filename}: ${err.message}`);
      continue;
    }

    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      errors.push(`[${locale}] ${filename} must export a JSON object`);
      continue;
    }

    const enKeys = Object.keys(enObj);
    const locKeys = Object.keys(obj);
    const enKeySet = new Set(enKeys);
    const locKeySet = new Set(locKeys);

    for (const k of enKeys) {
      if (!locKeySet.has(k)) {
        errors.push(`[${locale}] ${filename} missing key "${k}"`);
      }
    }
    for (const k of locKeys) {
      if (!enKeySet.has(k)) {
        errors.push(`[${locale}] ${filename} has unexpected extra key "${k}"`);
      }
    }

    for (const k of enKeys) {
      if (!locKeySet.has(k)) continue;
      const val = obj[k];
      if (typeof val !== 'string' || val.trim().length === 0) {
        errors.push(`[${locale}] ${filename} key "${k}" must be a non-empty string`);
        continue;
      }

      const enPh = extractPlaceholders(String(enObj[k]));
      const locPh = extractPlaceholders(val);
      if (enPh.join(',') !== locPh.join(',')) {
        errors.push(
          `[${locale}] ${filename} key "${k}" placeholder mismatch: expected [${enPh.join(', ')}], got [${locPh.join(', ')}]`
        );
      }

      const complianceHit = checkCompliance(val);
      if (complianceHit) {
        errors.push(`[${locale}] ${filename} key "${k}" violates compliance rule (${complianceHit})`);
      }
    }

    if (filename === 'manifest.json' && typeof obj.extDescription === 'string') {
      if (obj.extDescription.length > 132) {
        errors.push(
          `[${locale}] manifest.json extDescription exceeds 132 characters (${obj.extDescription.length})`
        );
      }
    }
  }

  if (locale !== 'en') {
    const privacyPath = path.join(PRIVACY_I18N_DIR, `PRIVACY_POLICY.${locale}.md`);
    if (!fs.existsSync(privacyPath)) {
      errors.push(`[${locale}] Missing localized privacy policy: ${path.relative(ROOT, privacyPath)}`);
    } else {
      const md = fs.readFileSync(privacyPath, 'utf8');
      if (md.trim().length === 0) {
        errors.push(`[${locale}] ${path.relative(ROOT, privacyPath)} is empty`);
      }
      const h2Count = countH2Headings(md);
      if (h2Count !== enPrivacyHeadingCount) {
        errors.push(
          `[${locale}] ${path.relative(ROOT, privacyPath)} has ${h2Count} "## " headings, expected ${enPrivacyHeadingCount}`
        );
      }
      for (const token of REQUIRED_PRIVACY_IDENTIFIERS) {
        if (!md.includes(token)) {
          errors.push(
            `[${locale}] ${path.relative(ROOT, privacyPath)} missing preserved identifier "${token}"`
          );
        }
      }
    }
  }
}

if (errors.length > 0) {
  console.error(`[validate-i18n] FAILED with ${errors.length} error(s):`);
  for (const e of errors.slice(0, 60)) {
    console.error(`  - ${e}`);
  }
  if (errors.length > 60) {
    console.error(`  ... and ${errors.length - 60} more error(s)`);
  }
  process.exit(1);
}

console.log(
  `[validate-i18n] OK: validated ${targetLocales.length} locale(s) across ${CATALOG_FILES.length} catalogs + privacy policy.`
);
