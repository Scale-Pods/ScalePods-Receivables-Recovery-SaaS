export type PortalChannel = 'email' | 'whatsapp' | 'voice';

export interface PortalVendor {
  companyName: string;
  companyLogo?: string | null;
  supportEmail?: string | null;
  currency: string;
}

export interface PortalPaymentTranche {
  id: string;
  amount: number;
  paymentMethod: string;
  paymentNote?: string;
  bankReference?: string;
  settledAt?: string;
  isPartial?: boolean;
}

export interface PortalInvoice {
  id: string;
  invoiceNumber: string;
  customerCompany: string;
  dueDate: string;
  daysOverdue: number;
  currency: string;
  amount: number;
  paidAmount: number;
  originalAmount?: number;
  originalCurrency?: string;
  status: 'active' | 'paused' | 'disputed' | 'promise';
  promisedDate?: string | null;
  pauseUntil?: string | null;
  pauseReason?: string | null;
  hasDispute: boolean;
  disputeReason?: string | null;
  hasProofFile: boolean;
  proofName?: string | null;
  proofUploadedAt?: string | null;
  paymentHistory: PortalPaymentTranche[];
  optedOutChannels: PortalChannel[];
  isPrimary?: boolean;
}

export interface PortalDataResponse {
  success: boolean;
  code?: string;
  message?: string;
  expiresAt?: string;
  vendor?: PortalVendor;
  primaryInvoiceId?: string | null;
  invoices?: PortalInvoice[];
  optedOutChannels?: PortalChannel[];
}

export interface ProofAttachmentPayload {
  fileName: string;
  mimeType: string;
  base64: string;
}

async function readPortalJson(response: Response): Promise<Record<string, any>> {
  const raw = await response.text();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

export async function fetchCustomerPortal(token: string): Promise<PortalDataResponse> {
  try {
    const res = await fetch(`/api/customer-portal?token=${encodeURIComponent(token)}`, {
      method: 'GET',
    });
    const data = await readPortalJson(res);
    if (!res.ok) {
      return {
        success: false,
        code: typeof data.code === 'string' ? data.code : undefined,
        message:
          typeof data.message === 'string' && data.message
            ? data.message
            : 'Unable to open this customer portal link.',
      };
    }
    return data as PortalDataResponse;
  } catch {
    return {
      success: false,
      message: 'Network error while opening your customer portal.',
    };
  }
}

export async function submitCustomerPortalAction(payload: {
  token: string;
  action: 'report_paid' | 'will_pay' | 'raise_dispute' | 'opt_out_channel';
  invoiceId?: string;
  paymentScope?: 'full' | 'partial';
  amount?: number;
  paymentMethod?: string;
  reference?: string;
  note?: string;
  promisedDate?: string;
  reason?: string;
  proofFile?: ProofAttachmentPayload | null;
  optedOutChannels?: PortalChannel[];
}): Promise<{
  success: boolean;
  message: string;
  code?: string;
  linkConsumed?: boolean;
  invoice?: PortalInvoice;
  optedOutChannels?: PortalChannel[];
}> {
  try {
    const res = await fetch('/api/customer-portal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await readPortalJson(res);
    if (!res.ok || data.success !== true) {
      return {
        success: false,
        code: typeof data.code === 'string' ? data.code : undefined,
        message:
          typeof data.message === 'string' && data.message
            ? data.message
            : 'Unable to submit your update right now. Please try again.',
      };
    }
    return {
      success: true,
      message: String(data.message || 'Submitted.'),
      ...(data.linkConsumed ? { linkConsumed: true } : {}),
      invoice: data.invoice as PortalInvoice | undefined,
      optedOutChannels: data.optedOutChannels as PortalChannel[] | undefined,
    };
  } catch {
    return {
      success: false,
      message: 'Network error while saving your update. Please check your connection.',
    };
  }
}

export async function fetchProofDownloadUrl(params: {
  invoiceId: string;
  customerUid?: string;
  customerEmail?: string;
}): Promise<{ signedUrl: string | null; proofName: string | null }> {
  try {
    const res = await fetch('/api/customer-portal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'get_proof_url',
        ...params,
      }),
    });
    const data = await readPortalJson(res);
    if (!res.ok || !data.success) {
      return { signedUrl: null, proofName: null };
    }
    return {
      signedUrl: typeof data.signedUrl === 'string' ? data.signedUrl : null,
      proofName: typeof data.proofName === 'string' ? data.proofName : null,
    };
  } catch {
    return { signedUrl: null, proofName: null };
  }
}
