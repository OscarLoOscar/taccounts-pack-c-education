// WhatsApp 入貨 (AI goods receipt) flow.
//
// Flow (matches the ECST demo video):
//   1. Owner/admin sends a photo of a handwritten delivery note with
//      caption 入貨 (or 入倉 / 入庫).
//   2. Bot runs `acc goods-receipt intake` (Ollama qwen3-vl:8b-instruct) and
//      replies with the confirmation card (供應商 / 入倉日期 / 產品信息).
//   3. Owner replies YES → if supplier is missing bot asks 「供應商」 → owner
//      types the supplier name → `acc goods-receipt confirm` posts stock,
//      HKCN####/YY number, supplier bill + Dr 存貨 / Cr 應付 → bot sends the
//      進貨單 PDF back to WhatsApp.
//   4. Owner may send a correction template: 修改 / 牛腱肉 8盒 / 美國肥牛片 4盒.
//
// State is kept per chat target by the router (15 minute TTL).

export const GOODS_RECEIPT_CAPTION_RE =
  /^\s*\/?(入貨|入倉|入庫|入货|进仓|进库)(\s|$|[:：])/u;

export const GOODS_RECEIPT_CORRECTION_RE =
  /^\s*\/?(修改|更正|改單|入貨修改|入貨更正|模板)\s*/u;

export function isGoodsReceiptCaption(text) {
  return GOODS_RECEIPT_CAPTION_RE.test(String(text ?? ''));
}

export function isGoodsReceiptCorrection(text) {
  return GOODS_RECEIPT_CORRECTION_RE.test(String(text ?? ''));
}

function formatQty(value) {
  const num = Number(value ?? 0);
  if (!Number.isFinite(num)) return String(value ?? '');
  const rounded = Math.round(num * 10_000) / 10_000;
  return Number.isInteger(rounded)
    ? String(rounded)
    : String(Number(rounded.toFixed(4)));
}

function formatMoney(cents) {
  const value = Number(cents ?? 0) / 100;
  return `$${value.toLocaleString('en-HK', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

/**
 * Build the WhatsApp confirmation card from a goods receipt detail JSON
 * (as printed by `acc goods-receipt show --json` / `confirm --json`).
 */
export function goodsReceiptSummaryText(detail) {
  const receipt = detail?.receipt ?? {};
  const supplier =
    detail?.supplier?.name ?? receipt.supplier_name_text ?? '';
  const items = Array.isArray(detail?.items) ? detail.items : [];
  const lines = items.map(
    (item) => `${item.ai_text} ${formatQty(item.qty)}${item.unit}`,
  );
  return [
    `供應商: ${supplier}`,
    `入倉日期: ${receipt.received_date ?? ''}`,
    '產品信息:',
    ...lines,
    '',
    '請確認信息是否正確，正確回覆 yes，非正確請按照模板重新修改發送，謝謝您的配合',
  ].join('\n');
}

export function createGoodsReceiptCommands(deps) {
  const {
    runAcc,
    getState,
    setState,
    clearState,
    log,
    errorMessage,
    now = () => Date.now(),
    maxAgeMs = 15 * 60 * 1000,
  } = deps;

  function stateFor(target) {
    const state = getState();
    if (!state || state.target !== target) return null;
    if (
      typeof state.savedAt !== 'number' ||
      now() - state.savedAt > maxAgeMs
    ) {
      clearState();
      return null;
    }
    if (state.stage !== 'awaiting_yes' && state.stage !== 'awaiting_supplier') {
      return null;
    }
    return state;
  }

  async function confirmDraft({ state, supplier }) {
    const company = state.company;
    let result;
    try {
      result = await runAcc([
        'goods-receipt',
        'confirm',
        '--company',
        company,
        '--id',
        state.receiptId,
        '--supplier',
        supplier,
        '--json',
      ]);
    } catch (error) {
      // Keep the draft and go back to awaiting_yes so staff can map the
      // product (or fix the unit) and reply YES again.
      setState({ ...state, stage: 'awaiting_yes', savedAt: now() });
      return {
        handled: true,
        text: `⚠️ 未能確認入貨：${errorMessage(error)}`,
      };
    }

    clearState();
    const number = result?.receipt?.number ?? '';
    let pdfPath = '';
    try {
      const artifact = await runAcc([
        'goods-receipt',
        'pdf',
        '--company',
        company,
        '--id',
        number || state.receiptId,
        '--json',
      ]);
      pdfPath = artifact?.pdfPath ?? '';
    } catch (error) {
      log(`goods receipt pdf error: ${errorMessage(error)}`);
    }

    const lines = [
      `✅ 已確認入貨 ${number}`.trim(),
      `供應商：${
        result?.supplier?.name ??
        result?.receipt?.supplier_name_text ??
        supplier
      }`,
      `合計：${formatQty(result?.receipt?.total_qty)} 件 / ${formatMoney(
        result?.receipt?.total_cents,
      )}`,
    ];
    if (result?.bill?.number) {
      lines.push(
        `供應商帳單：${result.bill.number}（Dr 存貨 / Cr 應付）`,
      );
    }
    if (result?.journal?.entry_no) {
      lines.push(`分錄：${result.journal.entry_no}`);
    }
    if (pdfPath) {
      lines.push('', pdfPath);
    }
    return { handled: true, text: lines.join('\n') };
  }

  /**
   * Handle a 入貨 photo (caption 入貨) for the given chat target.
   */
  async function handlePhoto({
    company,
    imagePath,
    messageId,
    target,
    operator,
  }) {
    if (!imagePath) {
      return {
        handled: true,
        text: '⚠️ 搵唔到相片檔案，請再傳送一次「入貨」相片。',
      };
    }
    const args = [
      'goods-receipt',
      'intake',
      '--company',
      company,
      '--file',
      imagePath,
      '--source',
      'whatsapp',
      '--json',
    ];
    if (messageId) args.push('--message-id', String(messageId));
    if (operator) args.push('--operator', operator);

    let result;
    try {
      result = await runAcc(args);
    } catch (error) {
      log(`goods receipt intake error: ${errorMessage(error)}`);
      return {
        handled: true,
        text: `⚠️ 入貨辨識失敗：${errorMessage(error)}`,
      };
    }

    if (result?.status === 'awaiting_confirm') {
      const receiptId = result.receipt?.receipt?.id ?? result.receiptId;
      if (!receiptId) {
        return { handled: true, text: '⚠️ 入貨辨識失敗：未建立到草稿。' };
      }
      setState({
        stage: 'awaiting_yes',
        receiptId,
        target,
        company,
        savedAt: now(),
      });
      const summary =
        result.summaryText ?? goodsReceiptSummaryText(result.receipt);
      return { handled: true, text: summary };
    }
    if (result?.status === 'ocr_unavailable') {
      return { handled: true, text: `⚠️ ${result.message}` };
    }
    return {
      handled: true,
      text: `⚠️ ${result?.message ?? 'AI 入貨辨識失敗，請再試一次。'}`,
    };
  }

  /**
   * Handle a text message while a 入貨 draft is waiting for YES / supplier /
   * correction. Returns { handled: false } when there is no pending draft.
   */
  async function handlePendingText({ body, target }) {
    const state = stateFor(target);
    if (!state) return { handled: false };
    const text = String(body ?? '').trim();
    const company = state.company;

    if (state.stage === 'awaiting_supplier') {
      if (!text) {
        return { handled: true, text: '供應商' };
      }
      return confirmDraft({ state, supplier: text });
    }

    // stage === 'awaiting_yes'
    if (/\bYES\b/i.test(text) || /^(係|是|好|確認|無問題)$/u.test(text)) {
      let detail;
      try {
        detail = await runAcc([
          'goods-receipt',
          'show',
          '--company',
          company,
          '--id',
          state.receiptId,
          '--json',
        ]);
      } catch (error) {
        return {
          handled: true,
          text: `⚠️ 搵唔到入貨草稿：${errorMessage(error)}`,
        };
      }
      const supplier = (
        detail?.receipt?.supplier_name_text ??
        detail?.supplier?.name ??
        ''
      ).trim();
      if (!supplier) {
        setState({ ...state, stage: 'awaiting_supplier', savedAt: now() });
        return { handled: true, text: '供應商' };
      }
      return confirmDraft({ state, supplier });
    }

    if (isGoodsReceiptCorrection(text)) {
      try {
        const updated = await runAcc([
          'goods-receipt',
          'correct',
          '--company',
          company,
          '--id',
          state.receiptId,
          '--text',
          text,
          '--json',
        ]);
        setState({ ...state, savedAt: now() });
        return { handled: true, text: goodsReceiptSummaryText(updated) };
      } catch (error) {
        return {
          handled: true,
          text: `⚠️ 修改模板未能套用：${errorMessage(error)}`,
        };
      }
    }

    return {
      handled: true,
      text: '請回覆 yes 確認，或用修改模板（例：修改 / 牛腱肉 8盒 / 美國肥牛片 4盒 / 日期 2026-10-31）。',
    };
  }

  return {
    handlePhoto,
    handlePendingText,
    stateFor,
    confirmDraft,
  };
}
