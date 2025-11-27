const fs = require('fs');
const path = require('path');
const { webkit } = require('playwright');

const OUTPUT_DIR = path.join(process.cwd(), 'outputs');
const CAPTCHA_PATH = path.join(OUTPUT_DIR, 'captcha.png');
const TABLE_DATA_PATH = path.join(OUTPUT_DIR, 'table-results.json');
const TABLE_SCREENSHOT_PATH = path.join(OUTPUT_DIR, 'table.png');

const OPENAI_API_KEY = process.env.OPENAI_API_KEY || '';

const SELECTIONS = {
  selectedState: 'Karnataka',
  selectedDistrict: 'BENGALURU URBAN',
  selectedSectors: ['Differently Abled'],
  selectedNgoTypes: ['Section 8 Company', 'Society', 'Trust'],
};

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

async function extractTable(page) {
  await page.waitForSelector('table', { timeout: 60000 });
  return page.$eval('table', (table) => {
    const headerNodes = Array.from(table.querySelectorAll('thead th'));
    const headers =
      headerNodes.length > 0
        ? headerNodes.map((node) => node.textContent.trim() || null)
        : null;
    const rows = Array.from(table.querySelectorAll('tbody tr')).map((tr) => {
      const cells = Array.from(tr.querySelectorAll('td'));
      const rowObj = {};
      cells.forEach((cell, index) => {
        const key =
          headers?.[index] ||
          `column${index + 1}` ||
          `column${index + 1}`;
        rowObj[key] = cell.textContent.trim().replace(/\s+/g, ' ');
      });
      return rowObj;
    });
    return {
      headers: headers ?? [],
      rowCount: rows.length,
      rows,
    };
  });
}

async function collectAllTableRows(page) {
  const aggregatedRows = [];
  let headers = null;
  await page.waitForSelector('.p-paginator-bottom', { timeout: 20000 });
  while (true) {
    const tableData = await extractTable(page);
    if (!headers) {
      headers = tableData.headers;
    }
    aggregatedRows.push(...tableData.rows);

    if ((await page.locator('.p-paginator-bottom').count()) === 0) {
      break;
    }
    const nextButton = page.locator('.p-paginator-bottom .p-paginator-next').first();
    await nextButton.waitFor({ state: 'attached', timeout: 10000 });
    const nextDisabled = await nextButton.evaluate(
      (btn) => btn.disabled || btn.classList.contains('p-disabled')
    );
    if (nextDisabled) {
      break;
    }

    const currentButton = page.locator('.p-paginator-bottom .p-paginator-pages button[aria-current="page"]');
    const currentLabel = await currentButton.getAttribute('aria-label');
    const currentPageNumber = Number.parseInt(currentLabel ?? '1', 10) || 1;
    const nextLabel = `${currentPageNumber + 1}`;

    await nextButton.click();
    await page.waitForFunction(
      (label) => {
        const current = document.querySelector('.p-paginator-pages button[aria-current="page"]');
        return current?.getAttribute('aria-label') === label;
      },
      nextLabel
    );
    await page.waitForTimeout(1000);
  }

  return {
    headers: headers ?? [],
    rows: aggregatedRows,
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

  await page.waitForTimeout(5000);
  const tableLocator = page.locator('table').first();
  await tableLocator.waitFor({ state: 'visible', timeout: 60000 });
  await tableLocator.screenshot({ path: TABLE_SCREENSHOT_PATH });
  const tableData = await collectAllTableRows(page);

  fs.writeFileSync(
    TABLE_DATA_PATH,
    JSON.stringify(
      {
        capturedAt: new Date().toISOString(),
        selections: SELECTIONS,
        table: {
          headers: tableData.headers,
          rows: tableData.rows,
          rowCount: tableData.rows.length,
        },
        assets: {
          captcha: CAPTCHA_PATH,
          tableScreenshot: TABLE_SCREENSHOT_PATH,
        },
      },
      null,
      2
    )
  );

  console.log(`Table captured with ${tableData.rows.length} rows across all pages. Data written to ${TABLE_DATA_PATH}.`);
  await browser.close();
}

run().catch((err) => {
  console.error('Search workflow failed:', err);
  process.exit(1);
});
