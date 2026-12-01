/**
 * Webhook Dispatcher for Plan Purchases and Upgrades
 * Sends lead & plan purchase activity to the designated n8n automation webhook.
 */

import { getCurrencySymbol } from './currency';

export interface PlanWebhookPayload {
  name: string;
  email: string;
  companyName?: string;
  plan: string;
  planId?: string;
  billingCycle?: 'monthly' | 'annual';
  amount?: number | string;
  status?: string;
  timestamp?: string;
}

export interface CreateOrderRequest {
  name: string;
  email: string;
  companyName?: string;
  plan: string;
  planId: string;
  billingCycle: 'monthly' | 'annual';
  amount: number;
}

export interface CreateOrderResponse {
  orderId: string | null;
  amountInPaise: number | null;
  currency: string;
  keyId?: string | null;
  /** True when the n8n response explicitly reports success. */
  success?: boolean;
  rawResponse?: any;
}

/**
 * Shape returned by the purchase webhook after payment confirmation, e.g.
 * `{ success: true, order_id: $json.id, amount: $json.amount, currency: $json.currency, key_id: "rzp_live_..." }`
 */
export interface PlanWebhookResponse {
  success: boolean;
  orderId: string | null;
  amountInPaise: number | null;
  currency: string;
  keyId: string | null;
  raw: any;
}

export interface PaymentVerificationWebhookResult extends PlanWebhookResponse {
  /** Whether the webhook accepted the request (including no-cors fallback). */
  delivered: boolean;
}

/**
 * n8n "Respond to Webhook" can return a plain object, an array, or `{ data: [...] }`.
 * Flatten those shapes and normalize snake_case/camelCase Razorpay fields so the
 * browser can reliably read success, order_id, amount, currency and key_id.
 */
function parsePlanWebhookResponse(rawText: string, fallbackAmountInPaise: number): PlanWebhookResponse {
  const empty: PlanWebhookResponse = {
    success: false,
    orderId: null,
    amountInPaise: fallbackAmountInPaise,
    currency: 'INR',
    keyId: null,
    raw: null,
  };

  if (!rawText) return empty;

  let json: any;
  try {
    json = JSON.parse(rawText);
  } catch {
    return empty;
  }

  let obj: any = Array.isArray(json) ? json[0] : json;
  if (obj && typeof obj === 'object' && obj.data) {
    const nested = Array.isArray(obj.data) ? obj.data[0] : obj.data;
    if (nested && typeof nested === 'object') {
      // Keep top-level flags (success/key_id) while exposing nested order fields.
      obj = { ...obj, ...nested };
    }
  }
  if (!obj || typeof obj !== 'object') return empty;

  const rawOrderId = obj.order_id ?? obj.orderId ?? obj.id ?? null;
  const orderId =
    typeof rawOrderId === 'string' && rawOrderId.trim() ? rawOrderId.trim() : null;

  let amountInPaise = fallbackAmountInPaise;
  const rawAmount = obj.amount ?? obj.amountInPaise ?? null;
  if (rawAmount !== null && rawAmount !== undefined && rawAmount !== '') {
    const parsedAmount = Number(String(rawAmount).replace(/[^0-9.]/g, ''));
    if (!Number.isNaN(parsedAmount)) amountInPaise = Math.round(parsedAmount);
  }

  const status = String(obj.status || '').toLowerCase();
  const success =
    obj.success === true ||
    obj.success === 'true' ||
    status === 'success' ||
    status === 'payment_successful' ||
    status === 'captured';

  const keyCandidate = obj.key_id ?? obj.keyId ?? obj.key ?? null;

  return {
    success,
    orderId,
    amountInPaise,
    currency:
      typeof obj.currency === 'string' && obj.currency.trim() ? obj.currency.trim() : 'INR',
    keyId: typeof keyCandidate === 'string' && keyCandidate.startsWith('rzp_') ? keyCandidate : null,
    raw: obj,
  };
}

export interface PaymentVerificationPayload {
  razorpay_payment_id: string;
  razorpay_order_id?: string;
  razorpay_signature?: string;
  name: string;
  email: string;
  companyName?: string;
  plan: string;
  planId: string;
  billingCycle: 'monthly' | 'annual';
  amount: number;
}

export interface InvoiceExtractionWebhookPayload {
  // Extracted Invoice Details (nullable as extracted)
  invoiceNumber: string | null;
  customerCompany: string | null;
  customerName: string | null;
  customerEmail: string | null;
  customerPhone: string | null;
  amount: number | null;
  currency?: string | null;
  currencyCode?: string | null;
  dueDate: string | null;
  daysOverdue?: number;
  bucket?: string;
  recommendedSequence?: string;
  confidenceScore?: number;
  fileName?: string | null;
  fileSize?: string | null;

  // Active User Account Context
  customer_uid?: string;
  customerUid?: string;
  userId?: string;
  clientId?: string;
  userEmail: string;
  userTier: string;
  userName?: string;
  userCompany?: string;

  timestamp?: string;
}

const DEFAULT_WEBHOOK_URL = 'https://n8n.srv1711190.hstgr.cloud/webhook/a9ba9cc7-ece8-4fb8-b9a5-be6089e426fe';
const DEFAULT_INVOICE_EXTRACTION_WEBHOOK_URL = 'https://n8n.srv1711190.hstgr.cloud/webhook/35525ae3-330b-4347-a870-2b5da1de70f8';
const DEFAULT_SEQUENCE_WEBHOOK_URL = 'https://n8n.srv1711190.hstgr.cloud/webhook/046cf1c5-9a4b-4b36-a427-0100dd11d797';

/**
 * Creates a Razorpay Order via the server-side n8n webhook.
 * Parses and returns the generated order_id from Razorpay's API response.
 */
export async function createRazorpayOrderViaWebhook(data: CreateOrderRequest): Promise<CreateOrderResponse> {
  const webhookUrl =
    import.meta.env.VITE_N8N_PURCHASE_WEBHOOK_URL ||
    DEFAULT_WEBHOOK_URL;

  const amountInPaise = Math.round(data.amount * 100);

  const payload = {
    action: 'create_razorpay_order',
    name: data.name || 'Anonymous User',
    email: data.email || '',
    companyName: data.companyName || '',
    plan: data.plan,
    planId: data.planId,
    billingCycle: data.billingCycle,
    amount: data.amount,
    amountInPaise,
    currency: 'INR',
    status: 'pay_via_razorpay_clicked',
    timestamp: new Date().toISOString(),
  };

  try {
    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    if (res.ok) {
      const parsed = parsePlanWebhookResponse(await res.text(), amountInPaise);
      // Both the old `{ id: "order_..." }` and the new `{ success: true, order_id: ... }`
      // responses are handled by the shared parser above.
      if (parsed.orderId && parsed.orderId.startsWith('order_')) {
        return {
          orderId: parsed.orderId,
          amountInPaise: parsed.amountInPaise,
          currency: parsed.currency,
          keyId: parsed.keyId,
          success: parsed.success,
          rawResponse: parsed.raw,
        };
      }
    }
  } catch (err) {
    console.warn('Webhook order creation error, falling back:', err);
  }

  return {
    orderId: null,
    amountInPaise,
    currency: 'INR',
    success: false,
  };
}

/**
 * Sends completed payment details (payment_id, order_id, signature) to backend/n8n for verification
 */
export async function sendPaymentVerificationWebhook(
  data: PaymentVerificationPayload
): Promise<PaymentVerificationWebhookResult> {
  const webhookUrl =
    import.meta.env.VITE_N8N_PURCHASE_WEBHOOK_URL ||
    DEFAULT_WEBHOOK_URL;
  const fallbackAmountInPaise = Math.round(data.amount * 100);

  const payload = {
    action: 'verify_payment',
    status: 'payment_successful',
    razorpay_payment_id: data.razorpay_payment_id,
    razorpay_order_id: data.razorpay_order_id || '',
    razorpay_signature: data.razorpay_signature || '',
    name: data.name,
    email: data.email,
    companyName: data.companyName || '',
    plan: data.plan,
    planId: data.planId,
    billingCycle: data.billingCycle,
    amount: data.amount,
    timestamp: new Date().toISOString(),
  };

  try {
    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
    return {
      ...parsePlanWebhookResponse(await res.text(), fallbackAmountInPaise),
      delivered: res.ok,
    };
  } catch (err) {
    try {
      await fetch(webhookUrl, {
        method: 'POST',
        mode: 'no-cors',
        headers: {
          'Content-Type': 'text/plain',
        },
        body: JSON.stringify(payload),
      });
      // no-cors responses cannot be read, so success is reported by the
      // Razorpay payment handler rather than by this webhook response.
      return {
        success: false,
        orderId: data.razorpay_order_id || null,
        amountInPaise: fallbackAmountInPaise,
        currency: 'INR',
        keyId: null,
        raw: null,
        delivered: true,
      };
    } catch (fallbackErr) {
      console.warn('Payment verification delivery error:', fallbackErr);
      return {
        success: false,
        orderId: data.razorpay_order_id || null,
        amountInPaise: fallbackAmountInPaise,
        currency: 'INR',
        keyId: null,
        raw: null,
        delivered: false,
      };
    }
  }
}

/**
 * Sends customer details (Name, Email, Company, Selected Plan) to n8n webhook
 */
export async function sendPlanPurchaseWebhook(data: PlanWebhookPayload): Promise<void> {
  const webhookUrl =
    import.meta.env.VITE_N8N_PURCHASE_WEBHOOK_URL ||
    DEFAULT_WEBHOOK_URL;

  const payload = {
    name: data.name || 'Anonymous User',
    email: data.email || '',
    companyName: data.companyName || '',
    plan: data.plan,
    planId: data.planId || data.plan.toLowerCase(),
    billingCycle: data.billingCycle || 'monthly',
    amount: data.amount ?? '',
    status: data.status || 'plan_selected',
    timestamp: data.timestamp || new Date().toISOString(),
  };

  try {
    // Attempt standard POST with JSON
    await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
  } catch (err) {
    // Fallback using text/plain (avoids CORS preflight rejection if webhook CORS headers are strict)
    try {
      await fetch(webhookUrl, {
        method: 'POST',
        mode: 'no-cors',
        headers: {
          'Content-Type': 'text/plain',
        },
        body: JSON.stringify(payload),
      });
    } catch (fallbackErr) {
      console.warn('Webhook notification delivery notice:', fallbackErr);
    }
  }
}

/**
 * Sends extracted invoice details along with logged-in user email and tier to n8n webhook
 */
export async function sendInvoiceExtractionWebhook(data: InvoiceExtractionWebhookPayload): Promise<void> {
  const webhookUrl =
    import.meta.env.VITE_N8N_INVOICE_WEBHOOK_URL ||
    DEFAULT_INVOICE_EXTRACTION_WEBHOOK_URL;

  const resolvedUid = data.customer_uid || data.customerUid || data.userId || data.clientId || '';

  const payload = {
    // User Context
    customer_uid: resolvedUid,
    customerUid: resolvedUid,
    userId: data.userId || resolvedUid,
    clientId: data.clientId || resolvedUid,
    userEmail: data.userEmail || '',
    userTier: data.userTier || 'free',
    userName: data.userName || '',
    userCompany: data.userCompany || '',

    // Extracted Invoice Details
    invoiceNumber: data.invoiceNumber,
    customerCompany: data.customerCompany,
    customerName: data.customerName,
    customerEmail: data.customerEmail,
    customerPhone: data.customerPhone,
    amount: data.amount,
    currency: getCurrencySymbol(data.currency ?? data.currencyCode, '₹'),
    dueDate: data.dueDate,
    daysOverdue: data.daysOverdue ?? 0,
    bucket: data.bucket || 'early',
    recommendedSequence: data.recommendedSequence || 'standard',
    confidenceScore: data.confidenceScore ?? 0,
    fileName: data.fileName || null,
    fileSize: data.fileSize || null,

    status: 'invoice_extracted',
    timestamp: data.timestamp || new Date().toISOString(),
  };

  try {
    await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
  } catch (err) {
    try {
      await fetch(webhookUrl, {
        method: 'POST',
        mode: 'no-cors',
        headers: {
          'Content-Type': 'text/plain',
        },
        body: JSON.stringify(payload),
      });
    } catch (fallbackErr) {
      console.warn('Invoice extraction webhook delivery notice:', fallbackErr);
    }
  }
}

export interface InvoiceUploadExtractionRequest {
  file?: File | null;
  fileBase64?: string | null;
  fileName: string;
  fileSize?: string | null;
  fileType?: string | null;
  fileSizeBytes?: number;
  debtorEmail: string;
  debtorPhone: string;
  customer_uid?: string;
  customerUid?: string;
  userId?: string;
  clientId?: string;
  userEmail: string;
  userTier: string;
  userName?: string;
  userCompany?: string;
}

export interface N8nExtractedInvoiceResponse {
  invoiceNumber: string | null;
  customerCompany: string | null;
  customerName: string | null;
  customerEmail: string | null;
  customerPhone: string | null;
  amount: number | null;
  dueDate: string | null;
  confidenceScore?: number;
  isN8nSuccess: boolean;
  isWorkflowStarted?: boolean;
  rawResponse?: any;
}

/**
 * Sends uploaded invoice as multipart/form-data to n8n webhook
 * so the file binary is directly viewable in n8n's Binary tab and AI vision nodes.
 * Returns the parsed extraction result if n8n responds with extracted JSON.
 */
export async function uploadInvoiceToN8nForExtraction(
  data: InvoiceUploadExtractionRequest
): Promise<N8nExtractedInvoiceResponse> {
  const webhookUrl =
    import.meta.env.VITE_N8N_INVOICE_WEBHOOK_URL ||
    DEFAULT_INVOICE_EXTRACTION_WEBHOOK_URL;

  // Build multipart/form-data payload
  const formData = new FormData();

  // 1. Raw File binary (supports both 'file' and n8n's default 'data' binary property names)
  if (data.file) {
    formData.append('file', data.file, data.fileName || data.file.name);
    formData.append('data', data.file, data.fileName || data.file.name);
  }

  // 2. Action trigger & status
  formData.append('action', 'extract_invoice_details');
  formData.append('status', 'upload_for_ai_extraction');
  formData.append('timestamp', new Date().toISOString());

  // 3. Debtor Contact Details (Required in intake form)
  formData.append('debtorEmail', data.debtorEmail);
  formData.append('debtorPhone', data.debtorPhone);
  formData.append('customerEmail', data.debtorEmail);
  formData.append('customerPhone', data.debtorPhone);

  // 4. File Metadata & Base64 string fallback
  formData.append('fileName', data.fileName);
  formData.append('fileType', data.fileType || data.file?.type || 'application/pdf');
  formData.append('fileSize', data.fileSize || '');
  if (data.fileSizeBytes) {
    formData.append('fileSizeBytes', data.fileSizeBytes.toString());
  }
  if (data.fileBase64) {
    formData.append('fileBase64', data.fileBase64);
  }

  // 5. Active Subscriber Context
  const resolvedUid = data.customer_uid || data.customerUid || data.clientId || data.userId || '';
  if (resolvedUid) {
    formData.append('customer_uid', resolvedUid);
    formData.append('customerUid', resolvedUid);
    formData.append('clientId', resolvedUid);
    formData.append('userId', resolvedUid);
  }
  formData.append('userEmail', data.userEmail || '');
  formData.append('userTier', data.userTier || 'free');
  formData.append('userName', data.userName || '');
  formData.append('userCompany', data.userCompany || '');

  try {
    const res = await fetch(webhookUrl, {
      method: 'POST',
      body: formData,
    });

    if (res.ok) {
      const text = await res.text();
      if (text) {
        try {
          const json = JSON.parse(text);
          const isStarted = Boolean(
            json && (json.message === 'Workflow was started' || json.status === 'started' || json.success === true)
          );
          const extracted = Array.isArray(json) ? json[0] : (json.data || json.extracted || json.result || json);

          // Check if n8n returned any extracted fields
          const hasFields = Boolean(
            extracted && (
              extracted.invoiceNumber || extracted.invoice_number ||
              extracted.customerCompany || extracted.customer_company ||
              extracted.companyName || extracted.company_name ||
              extracted.amount !== undefined || extracted.total_amount !== undefined
            )
          );

          if (hasFields) {
            let parsedAmount: number | null = null;
            const rawAmt = extracted.amount ?? extracted.total_amount ?? extracted.totalAmount ?? extracted.grandTotal;
            if (rawAmt !== undefined && rawAmt !== null && rawAmt !== '') {
              const num = typeof rawAmt === 'number' ? rawAmt : parseFloat(String(rawAmt).replace(/[^0-9.]/g, ''));
              if (!isNaN(num)) parsedAmount = num;
            }

            return {
              invoiceNumber: extracted.invoiceNumber || extracted.invoice_number || extracted.invNumber || extracted.invoiceNo || null,
              customerCompany: extracted.customerCompany || extracted.customer_company || extracted.companyName || extracted.company_name || null,
              customerName: extracted.customerName || extracted.customer_name || extracted.contactPerson || extracted.name || null,
              customerEmail: extracted.customerEmail || extracted.customer_email || extracted.email || data.debtorEmail || null,
              customerPhone: extracted.customerPhone || extracted.customer_phone || extracted.phone || data.debtorPhone || null,
              amount: parsedAmount,
              dueDate: extracted.dueDate || extracted.due_date || null,
              confidenceScore: extracted.confidenceScore || extracted.confidence || 96,
              isN8nSuccess: true,
              isWorkflowStarted: true,
              rawResponse: extracted,
            };
          }

          if (isStarted) {
            return {
              invoiceNumber: null,
              customerCompany: null,
              customerName: null,
              customerEmail: data.debtorEmail,
              customerPhone: data.debtorPhone,
              amount: null,
              dueDate: null,
              isN8nSuccess: false,
              isWorkflowStarted: true,
              rawResponse: json,
            };
          }
        } catch (e) {
          console.warn('Could not parse JSON response from n8n webhook:', e);
        }
      }
    }
  } catch (err) {
    console.warn('n8n multipart upload fetch notice:', err);
  }

  return {
    invoiceNumber: null,
    customerCompany: null,
    customerName: null,
    customerEmail: data.debtorEmail,
    customerPhone: data.debtorPhone,
    amount: null,
    dueDate: null,
    isN8nSuccess: false,
    isWorkflowStarted: false,
  };
}

export interface SequenceStepWebhookData {
  id: string;
  day: number;
  stage: string;
  tone: string;
  channels: ('email' | 'whatsapp' | 'voice')[];
  headline: string;
  triggerRules: string[];
}

export interface SequenceCustomizationWebhookPayload {
  userId: string;
  customer_uid?: string;
  customerUid?: string;
  userEmail?: string;
  userName?: string;
  userCompany?: string;
  planTier?: string;
  billingCycle?: string;
  invoiceLimit?: number;
  voiceMinutesLimit?: number;
  totalDays: number;
  stepsCount: number;
  sequence: SequenceStepWebhookData[];
  status?: string;
  timestamp?: string;
}

/**
 * Webhook Dispatcher for Custom Cadence / Sequence Configurations
 * Dispatches customized recovery cadence details and user tier details to the automation webhook.
 */
export async function sendSequenceCustomizationWebhook(data: SequenceCustomizationWebhookPayload): Promise<boolean> {
  const webhookUrl =
    import.meta.env.VITE_N8N_SEQUENCE_WEBHOOK_URL ||
    DEFAULT_SEQUENCE_WEBHOOK_URL;

  const tier = (data.planTier || 'free').toLowerCase();
  const invoiceLimit = data.invoiceLimit ?? (tier === 'enterprise' ? 5000 : tier === 'growth' ? 300 : tier === 'basic' ? 50 : 10);
  const voiceMinutesLimit = data.voiceMinutesLimit ?? (tier === 'enterprise' ? 600 : tier === 'growth' ? 90 : 0);

  const resolvedUid = data.customer_uid || data.customerUid || data.userId;

  const payload = {
    event: 'sequence_customization_saved',
    customer_uid: resolvedUid,
    customerUid: resolvedUid,
    userId: data.userId || resolvedUid,
    userEmail: data.userEmail || '',
    userName: data.userName || '',
    userCompany: data.userCompany || '',

    // User Tier Details
    userTier: tier,
    tier: tier,
    planTier: tier,
    billingCycle: data.billingCycle || 'monthly',
    tierDetails: {
      tier: tier,
      tierName: tier.toUpperCase(),
      billingCycle: data.billingCycle || 'monthly',
      invoiceQuotaLimit: invoiceLimit,
      voiceMinutesLimit: voiceMinutesLimit,
      voiceAIAvailable: tier === 'growth' || tier === 'enterprise',
    },

    // Cadence & Custom Sequence details
    totalDays: data.totalDays,
    stepsCount: data.stepsCount,
    sequence: data.sequence,
    status: data.status || 'saved',
    timestamp: data.timestamp || new Date().toISOString(),
  };

  try {
    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
    return res.ok;
  } catch (err) {
    try {
      await fetch(webhookUrl, {
        method: 'POST',
        mode: 'no-cors',
        headers: {
          'Content-Type': 'text/plain',
        },
        body: JSON.stringify(payload),
      });
      return true;
    } catch (fallbackErr) {
      console.warn('Sequence webhook delivery notice:', fallbackErr);
      return false;
    }
  }
}
