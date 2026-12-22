import React, { useState } from 'react';
import { 
  X, 
  MessageSquare, 
  Send
} from 'lucide-react';
import { Invoice } from '../types/dashboard';

interface AnswerTicketModalProps {
  invoice: Invoice | null;
  onClose: () => void;
  onConfirmSendReply: (invoice: Invoice, replyText: string) => void;
}

export const AnswerTicketModal: React.FC<AnswerTicketModalProps> = ({
  invoice,
  onClose,
  onConfirmSendReply,
}) => {
  const [replyText, setReplyText] = useState(
    'Hi Priya, thanks for providing PO-99214. We have attached the updated GST invoice PDF with the purchase order referenced. Looking forward to the RTGS release today.'
  );

  if (!invoice) return null;

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-black/70 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-150">
      <div className="relative w-full max-w-lg rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#121215] shadow-2xl overflow-hidden p-5">
        
        <div className="flex items-center justify-between pb-3 mb-4 border-b border-zinc-200 dark:border-zinc-800">
          <div className="flex items-center gap-2">
            <MessageSquare className="w-5 h-5 text-zinc-500 dark:text-zinc-400" />
            <h3 className="font-bold text-base text-zinc-900 dark:text-white">
              Answer Customer Inquiry Ticket
            </h3>
          </div>
          <button onClick={onClose} className="p-1 rounded text-zinc-400 hover:text-zinc-900 dark:hover:text-white cursor-pointer">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Customer Ticket Context */}
        <div className="p-3 rounded-xl bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 text-xs text-zinc-800 dark:text-zinc-200 mb-4">
          <div className="font-bold text-zinc-900 dark:text-white font-mono mb-1">
            Ticket from {invoice.customerName} ({invoice.customerCompany}):
          </div>
          <p className="italic text-zinc-600 dark:text-zinc-300">
            "{invoice.ticketQuery || 'Please update the invoice with PO #PO-99214 so our accounts payable team can release the payment.'}"
          </p>
        </div>

        <div className="mb-4">
          <label className="block font-medium text-zinc-700 dark:text-zinc-300 text-xs mb-1">
            AI-Drafted 1-Tap Response:
          </label>
          <textarea
            rows={4}
            value={replyText}
            onChange={(e) => setReplyText(e.target.value)}
            className="w-full p-3 rounded-xl bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 text-xs text-zinc-900 dark:text-white focus:outline-none focus:border-zinc-400 dark:focus:border-zinc-600"
          />
        </div>

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-zinc-200 dark:border-zinc-800">
          <button
            onClick={onClose}
            className="px-3.5 py-1.5 rounded-lg text-xs font-medium border border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
          >
            Cancel
          </button>
          <button
            onClick={() => onConfirmSendReply(invoice, replyText)}
            className="px-4 py-1.5 rounded-lg text-xs font-bold text-white bg-zinc-900 dark:bg-white dark:text-zinc-900 hover:opacity-90 flex items-center gap-1.5 cursor-pointer shadow-sm"
          >
            <Send className="w-3.5 h-3.5" />
            <span>Send Reply</span>
          </button>
        </div>

      </div>
    </div>
  );
};
