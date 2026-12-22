/**
 * Shared TypeScript types for the DialNexa AI Voice & Telephony integration.
 *
 * Credentials stay in the existing encrypted `Credentials.call_key` column and
 * call results stay in `recovery_outreach.call_N_*`; these types describe the
 * sanitized DialNexa payloads and webhook events exchanged with the server.
 */

export interface DialnexaAgentConfig {
  title?: string;
  description?: string;
  conversation_start_type?: 'agent_defined';
  system_prompt_text?: string;
  welcome_message?: string;
  voice_id?: string;
  language_id?: string;
  llm_id?: string;
  boosted_keywords?: string[];
  reminder_message_interval?: number;
  end_call_on_silence_sec?: number;
  ring_duration_sec?: number;
  max_call_duration_sec?: number;
  outbound_phone_numbers?: string[];
  dynamic_variables?: Record<string, unknown>;
  functions?: unknown[];
  post_call_analysis?: Record<string, unknown>;
  listening_backchannel?: true;
  predictive_preprocessing_enabled?: true;
  is_published?: boolean;
  version_number?: number;
}

export interface DialnexaCallDispatch {
  phone_number: string;
  agent_id: string;
  phone_number_id?: string;
  agent_version_number?: number;
  dynamic_variables?: Record<string, unknown>;
  metadata?: Record<string, string>;
}

export interface DialnexaTranscriptLine {
  time: string;
  speaker: 'Customer' | 'Agent';
  text: string;
}

export interface DialnexaWebhookEvent {
  eventType: string;
  eventId: string;
  callId: string;
  durationSec: number;
  status: string;
  transcript: DialnexaTranscriptLine[];
  transcriptText: string;
  postCallAnalysis: Record<string, unknown> | null;
  recordingUrl: string;
  notes: string;
  sentiment: string;
  promisedDate: string;
  metadata: Record<string, unknown>;
  isTestCall: boolean;
}
