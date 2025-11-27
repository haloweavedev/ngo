const fs = require('fs');
const path = require('path');
const { webkit } = require('playwright');

const OUTPUT_DIR = path.join(process.cwd(), 'outputs');
const CAPTCHA_PATH = path.join(OUTPUT_DIR, 'captcha.png');
const TABLE_DETAILED_DATA_PATH = path.join(OUTPUT_DIR, 'table-detailed-data.json');

const OPENAI_API_KEY = process.env.OPENAI_API_KEY || '';

const SELECTIONS = {
  selectedState: 'Karnataka',
  selectedDistrict: 'BENGALURU URBAN',
  selectedSectors: ['Differently Abled'],
  selectedNgoTypes: ['Section 8 Company', 'Society', 'Trust'],
};

const TABLE_SELECTOR = '#pn_id_25-table';
const MAX_DETAILED_RECORDS = 10;

async function ensureOutputDir() {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
}

async function selectDropdownOption(page, formControlName, optionText) {
  const dropdown = page.locator(`p-dropdown[formcontrolname="${formControlName}"]`);
  await dropdown.waitFor({ state: 'visible', timeout: 20000 });
  await dropdown.locator('.p-dropdown-trigger').click();
  const option = page.locator('.p-dropdown-items li', { hasText: optionText }).first();
  await option.waitFor({ state: 'visible', timeout: 20000 });
  await option.click();
  await page.waitForTimeout(500);
}

async function selectMultiOptions(page, formControlName, optionTexts) {
  const multiselect = page.locator(`p-multiselect[formcontrolname="${formControlName}"]`);
  await multiselect.waitFor({ state: 'visible', timeout: 20000 });
  await multiselect.locator('.p-multiselect-label-container').click();
  await page.waitForSelector('.p-multiselect-panel:visible', { timeout: 20000 });
  const panel = page.locator('.p-multiselect-panel:visible').first();
  for (const text of optionTexts) {
    const item = panel.locator('.p-multiselect-item', { hasText: text }).first();
    await item.waitFor({ state: 'visible', timeout: 20000 });
    await item.click();
    await page.waitForTimeout(300);
  }
  await page.keyboard.press('Escape');
}

async function waitForSearchButtonEnabled(page) {
  const context = { selector: '#commonScrollTo button', text: 'Search' };
  await page.waitForFunction(
    ({ selector, text }) => {
      const buttons = Array.from(document.querySelectorAll(selector));
      const target = buttons.find((button) => button.textContent.trim() === text);
      return !!target && !target.disabled;
    },
    context,
    { timeout: 60000 }
  );
  return page.locator('#commonScrollTo button', { hasText: 'Search' }).first();
}

async function captureCaptcha(page) {
  const captchaCanvas = page.locator('canvas.captcha-canvas');
  await captchaCanvas.waitFor({ state: 'visible', timeout: 20000 });
  await captchaCanvas.screenshot({ path: CAPTCHA_PATH });
  const imageBase64 = fs.readFileSync(CAPTCHA_PATH, { encoding: 'base64' });
  return imageBase64;
}

async function decodeCaptchaText(imageBase64) {
  const apiKey = OPENAI_API_KEY;
  if (!apiKey) {
    throw new Error(
      'Set OPENAI_API_KEY before running this script so we can decode the captcha.'
    );
  }

  const body = {
    model: 'gpt-4o-mini',
    input: [
      {
        role: 'user',
        content: [
          {
            type: 'input_text',
            text: 'Extract the text shown in the attached captcha image. Reply with the characters only.',
          },
          {
            type: 'input_image',
            image_url: `data:image/png;base64,${imageBase64}`,
          },
        ],
      },
    ],
  };

  const response = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`OpenAI responded with ${response.status}: ${text}`);
  }

  const payload = await response.json();
  const text = extractTextFromOpenAIResponse(payload);
  if (!text) {
    throw new Error('Unable to determine captcha text from OpenAI response.');
  }
  return text;
}

function extractTextFromOpenAIResponse(payload) {
  if (!payload) return null;
  if (typeof payload.output_text === 'string' && payload.output_text.trim()) {
    return payload.output_text.trim();
  }

  const outputs = Array.isArray(payload.output) ? payload.output : [];
  const pieces = [];
  for (const output of outputs) {
    if (typeof output?.content === 'string') {
      pieces.push(output.content.trim());
      continue;
    }
    const content = Array.isArray(output?.content) ? output.content : [];
    for (const block of content) {
      if (block?.type === 'output_text' && typeof block.text === 'string') {
        pieces.push(block.text.trim());
      }
    }
  }

  return pieces.filter(Boolean).join(' ').trim();
}

async function waitForDetailExpansion(page, rowSelector) {
  try {
    await page.waitForFunction(
      (selector) => {
        const row = document.querySelector(selector);
        const detailRow = row?.nextElementSibling;
        return (
          !!detailRow &&
          detailRow.classList.contains('p-datatable-row-detail') &&
          detailRow.textContent.trim().length > 0
        );
      },
      rowSelector,
      { timeout: 5000 }
    );
  } catch {
    // fall through if detail row does not materialize quickly
  }
}

async function captureDetailSnapshot(page, rowSelector) {
  const detail = await page.evaluate((selector) => {
    const row = document.querySelector(selector);
    if (!row) return null;

    const detailRow = row.nextElementSibling;
    if (detailRow?.classList.contains('p-datatable-row-detail')) {
      return {
        source: 'table-row-detail',
        text: detailRow.textContent.trim().replace(/\s+/g, ' '),
        html: detailRow.innerHTML,
      };
    }

    const detailPanelSelectors = [
      '#ngoDetails',
      '#ngoDetail',
      '.ngo-detail',
      '.ngo-details',
      '.p-dialog .p-dialog-content',
      '.ui-dialog .ui-dialog-content',
      '.NgoDetailPanel',
    ];
    const visiblePanel = detailPanelSelectors
      .map((selector) => document.querySelector(selector))
      .find((el) => el && el.textContent && el.offsetParent !== null);

    if (visiblePanel) {
      return {
        source: visiblePanel.id ? `panel-${visiblePanel.id}` : 'detail-panel',
        text: visiblePanel.textContent.trim().replace(/\s+/g, ' '),
        html: visiblePanel.innerHTML,
      };
    }

    return null;
  }, rowSelector);

  return (
    detail ?? {
      source: 'not-found',
      text: '',
      html: '',
    }
  );
}

async function gatherDetailedRecords(page) {
  const rowLocator = page.locator(`${TABLE_SELECTOR} tbody tr`);
  await rowLocator.first().waitFor({ state: 'visible', timeout: 60000 });
  const totalRows = await rowLocator.count();
  const limit = Math.min(MAX_DETAILED_RECORDS, totalRows);
  const records = [];

  for (let index = 0; index < limit; index += 1) {
    const rowSelector = `${TABLE_SELECTOR} tbody tr:nth-child(${index + 1})`;
    const row = page.locator(rowSelector);
    const cellValues = await row.$$eval('td', (cells) =>
      cells.map((cell) => cell.textContent.trim().replace(/\s+/g, ' '))
    );
    const nameLink = row.locator('td.cursor-pointer a').first();
    const nameText = (await nameLink.textContent())?.trim() || `record-${index + 1}`;
    await nameLink.scrollIntoViewIfNeeded();
    await nameLink.click();
    await waitForDetailExpansion(page, rowSelector);
    await page.waitForTimeout(500);
    const detailSnapshot = await captureDetailSnapshot(page, rowSelector);

    records.push({
      index: index + 1,
      name: nameText,
      cells: cellValues,
      detail: detailSnapshot,
    });
  }

  return {
    requested: MAX_DETAILED_RECORDS,
    available: totalRows,
    rowsCaptured: records.length,
    records,
  };
}

async function run() {
  await ensureOutputDir();

  const browser = await webkit.launch();
  const page = await browser.newPage();
  await page.goto('https://ngodarpan.gov.in/#/search-ngo', {
    waitUntil: 'networkidle',
    timeout: 60000,
  });

  await selectDropdownOption(page, 'selectedState', SELECTIONS.selectedState);
  await page.waitForTimeout(1000);
  await selectDropdownOption(page, 'selectedDistrict', SELECTIONS.selectedDistrict);
  await selectMultiOptions(page, 'selectedSectors', SELECTIONS.selectedSectors);
  await selectMultiOptions(page, 'selectedNgoTypes', SELECTIONS.selectedNgoTypes);

  const captchaImageBase64 = await captureCaptcha(page);
  const captchaText = await decodeCaptchaText(captchaImageBase64);
  console.log('Decoded captcha text:', captchaText);
  await page.fill('#captchaInput', captchaText);

  const searchButton = await waitForSearchButtonEnabled(page);
  await searchButton.click();

  const detailStartTime = Date.now();
  const tableLocator = page.locator(TABLE_SELECTOR);
  await tableLocator.waitFor({ state: 'visible', timeout: 60000 });

  const detailedResult = await gatherDetailedRecords(page);
  const detailDurationMs = Date.now() - detailStartTime;

  const payload = {
    capturedAt: new Date().toISOString(),
    durationMs: detailDurationMs,
    durationHuman: `${(detailDurationMs / 1000).toFixed(2)}s`,
    selections: SELECTIONS,
    tableSelector: TABLE_SELECTOR,
    detailedResult,
  };

  fs.writeFileSync(TABLE_DETAILED_DATA_PATH, JSON.stringify(payload, null, 2));
  console.log(
    `Detailed data for ${detailedResult.records.length} records saved to ${TABLE_DETAILED_DATA_PATH}`
  );
  await browser.close();
}

run().catch((err) => {
  console.error('Detailed extraction workflow failed:', err);
  process.exit(1);
});
