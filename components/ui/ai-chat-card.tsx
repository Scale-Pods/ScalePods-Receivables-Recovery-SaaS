"use client";

import * as React from "react";
import { AnimatePresence, motion, useInView } from "motion/react";
import {
  ArrowUp,
  MessageCircleDashed,
  Plus,
  RefreshCw,
  Sparkles,
} from "lucide-react";

import { cn } from "@/lib/utils";

import MorphOrb from "@/components/ui/ai-thiking-orb-and-input";
import { useTypewriter } from "@/components/ui/ai-chat-card-utils/use-typewriter";

export interface AIChatCardProps {
  title?: string;
  subtitle?: string;
  greeting?: string;
  prompt?: string;
  /** Prompts the composer types out on a loop. */
  prompts?: string[];
  /** Turn the prompt-typing animation off. */
  autoType?: boolean;
  placeholder?: string;
  icon?: React.ReactNode;
  onSend?: (message: string) => void;
  onReset?: () => void;
  onAttach?: () => void;
  /** Show the "add files" button in the composer. */
  showAttach?: boolean;
  /** Small node shown before the subtitle, e.g. an online indicator. */
  statusIndicator?: React.ReactNode;
  /** Extra header control, e.g. an expand/collapse button. */
  headerAction?: React.ReactNode;
  /** Show the Sparkles launcher that slides the MorphOrb composer down. */
  showAiAction?: boolean;
  /** Called by MorphOrb with the submitted question; resolves to the answer. */
  aiSubmit?: (message: string) => Promise<string> | string;
  /** Increment to clear the composer without remounting the card. */
  resetKey?: number;
  /** Optional body content (e.g. a chat transcript). Replaces the empty state. */
  children?: React.ReactNode;
  className?: string;
}

const DEFAULT_PROMPTS = [
  "I'm building a chat for our app and the scroll behavior is driving me nuts. Every…",
  "Add a pricing table with a monthly/annual toggle",
  "Make my hero section feel more premium",
  "Generate a changelog page from our GitHub releases",
];

export function AIChatCard({
  title = "New Chat",
  subtitle = "How can I help you today?",
  greeting = "Morning, Arihant!",
  prompt = "What are we working on today? Press send to start a new conversation",
  prompts = DEFAULT_PROMPTS,
  autoType = true,
  placeholder = "Ask anything…",
  icon,
  onSend,
  onReset,
  onAttach,
  showAttach = true,
  statusIndicator,
  headerAction,
  showAiAction = false,
  aiSubmit,
  resetKey,
  children,
  className,
}: AIChatCardProps) {
  const rootRef = React.useRef<HTMLDivElement>(null);
  const textareaRef = React.useRef<HTMLTextAreaElement>(null);
  const inView = useInView(rootRef, { margin: "-10% 0px" });

  const [userActive, setUserActive] = React.useState(false);
  const [userMessage, setUserMessage] = React.useState("");
  const [spins, setSpins] = React.useState(0);
  const [aiOpen, setAiOpen] = React.useState(false);
  const lastResetKey = React.useRef(resetKey);

  React.useEffect(() => {
    if (lastResetKey.current === resetKey) return;
    lastResetKey.current = resetKey;
    setUserActive(false);
    setUserMessage("");
  }, [resetKey]);

  const { text: typedMessage } = useTypewriter(prompts, {
    typeMs: 48,
    deleteMs: 14,
    holdMs: 3400,
    gapMs: 900,
    enabled: autoType && inView && !userActive,
  });

  const message = userActive || !autoType ? userMessage : typedMessage;

  const takeOver = () => {
    if (userActive || !autoType) return;
    // The typed suggestions are only a placeholder animation — clicking should
    // start with an empty composer, not copy the suggestion into the message.
    setUserMessage("");
    setUserActive(true);
    requestAnimationFrame(() => textareaRef.current?.focus());
  };

  return (
    <div
      ref={rootRef}
      className={cn(
        "flex w-full flex-col rounded-[24px] bg-white",
        "shadow-[0_0_16.4px_1px_rgba(10,10,10,0.05),0_1px_3px_0_rgba(0,0,0,0.1),0_1px_2px_-1px_rgba(0,0,0,0.1)]",
        "dark:bg-neutral-950 dark:shadow-[0_0_0_1px_rgba(255,255,255,0.12),0_1px_3px_0_rgba(0,0,0,0.5)]",
        className,
      )}
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-4 border-b border-border px-5 pb-4 pt-5">
        <div>
          <h3 className="text-[16px] font-medium leading-6 text-foreground">
            {title}
          </h3>
          <p className="mt-0.5 flex items-center gap-1.5 text-sm leading-5 text-muted-foreground">
            {statusIndicator}
            <span>{subtitle}</span>
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {headerAction}
          <motion.button
            type="button"
            onClick={() => {
              setSpins((count) => count + 1);
              setUserActive(false);
              setUserMessage("");
              onReset?.();
            }}
            whileTap={{ scale: 0.9 }}
            aria-label="Reset conversation"
            className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-[18px] border border-border bg-white text-muted-foreground transition-colors hover:text-foreground dark:bg-neutral-950"
          >
            <motion.span
              animate={{ rotate: spins * 360 }}
              transition={{ type: "spring", bounce: 0.2, duration: 0.7 }}
              className="flex"
            >
              <RefreshCw className="h-4 w-4" />
            </motion.span>
          </motion.button>
        </div>
      </div>

      {/* Empty state, or a custom body such as a chat transcript */}
      <div
        className={cn(
          "flex flex-1 flex-col items-center justify-center px-8 py-10 text-center",
          children && "items-stretch justify-start overflow-hidden px-4 py-4 text-left",
        )}
      >
        {children ?? (
          <>
            <motion.div
              animate={{ y: [0, -3, 0] }}
              transition={{ duration: 3, repeat: Infinity, ease: "easeInOut" }}
              className="flex h-10 w-10 items-center justify-center rounded-[14px] bg-neutral-100 dark:bg-neutral-900"
            >
              {icon ?? <MessageCircleDashed className="h-5 w-5 text-foreground" />}
            </motion.div>
            <motion.p
              initial={{ opacity: 0, y: 8 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true }}
              transition={{ duration: 0.5, delay: 0.15, ease: "easeOut" }}
              className="mt-4 text-[18px] font-medium leading-7 tracking-[-0.45px] text-foreground"
            >
              {greeting}
            </motion.p>
            <motion.p
              initial={{ opacity: 0, y: 8 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true }}
              transition={{ duration: 0.5, delay: 0.25, ease: "easeOut" }}
              className="mt-1.5 max-w-[190px] text-sm leading-[22.75px] text-muted-foreground"
            >
              {prompt}
            </motion.p>
          </>
        )}
      </div>

      {/* Composer */}
      <div className="px-5 pb-5">
        <div className="rounded-[18px] bg-neutral-200/50 p-3 transition-colors focus-within:bg-neutral-200/70 dark:bg-neutral-800/50 dark:focus-within:bg-neutral-800/70">
          {/* Fixed-height, out-of-flow composer: the typing animation can never
              resize the card or push the transcript around. */}
          <div className="relative h-10 w-full">
            {userActive || !autoType ? (
              <textarea
                ref={textareaRef}
                value={userMessage}
                onChange={(event) => setUserMessage(event.target.value)}
                onKeyDown={(event) => {
                  if (
                    event.key === "Enter" &&
                    !event.shiftKey &&
                    !event.nativeEvent.isComposing
                  ) {
                    event.preventDefault();
                    onSend?.(message);
                  }
                }}
                placeholder={placeholder}
                className="absolute inset-0 h-full w-full resize-none bg-transparent text-sm leading-5 text-foreground outline-hidden placeholder:text-muted-foreground"
              />
            ) : (
              <div
                onClick={takeOver}
                className="absolute inset-0 cursor-text overflow-hidden text-left text-sm leading-5 text-muted-foreground"
              >
                {message}
                <motion.span
                  aria-hidden
                  className="ml-px inline-block h-3.5 w-px bg-muted-foreground align-middle"
                  animate={{ opacity: [1, 1, 0, 0] }}
                  transition={{
                    duration: 1,
                    repeat: Infinity,
                    times: [0, 0.5, 0.5, 1],
                  }}
                />
                {!message ? (
                  <span className="text-muted-foreground">{placeholder}</span>
                ) : null}
              </div>
            )}
          </div>
          <div
            className={cn(
              "mt-2 flex items-center",
              showAttach ? "justify-between" : "justify-end",
            )}
          >
            {showAttach ? (
              <motion.button
                type="button"
                onClick={onAttach}
                whileHover={{ rotate: 90 }}
                whileTap={{ scale: 0.88 }}
                transition={{ type: "spring", bounce: 0.4, duration: 0.4 }}
                aria-label="Add files"
                className="flex h-[30px] w-[30px] items-center justify-center rounded-[18px] border border-border bg-white text-foreground dark:bg-neutral-950"
              >
                <Plus className="h-4 w-4" />
              </motion.button>
            ) : null}
            <div className="flex items-center gap-1.5">
              {showAiAction ? (
                <motion.button
                  type="button"
                  onClick={() => setAiOpen((value) => !value)}
                  whileHover={{ rotate: 12, scale: 1.06 }}
                  whileTap={{ scale: 0.9 }}
                  aria-label={aiOpen ? "Hide AI prompt" : "Open AI prompt"}
                  aria-expanded={aiOpen}
                  className={cn(
                    "flex h-[30px] w-[30px] items-center justify-center rounded-[18px] border border-border bg-white transition-colors dark:bg-neutral-950",
                    aiOpen
                      ? "border-violet-300 text-violet-600 dark:border-violet-500/40 dark:text-violet-300"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <Sparkles className="h-4 w-4" />
                </motion.button>
              ) : null}
              <motion.button
                type="button"
                onClick={() => onSend?.(message)}
                whileHover={{
                  scale: 1.08,
                  transition: { type: "spring", bounce: 0.5, duration: 0.4 },
                }}
                whileTap={{
                  scale: 0.88,
                  transition: { type: "spring", bounce: 0.5, duration: 0.4 },
                }}
                aria-label="Send message"
                className="group flex h-[30px] w-[30px] items-center justify-center rounded-[18px] bg-black text-white dark:bg-white dark:text-neutral-950"
              >
                <ArrowUp className="h-4 w-4 transition-transform duration-200 group-hover:-translate-y-px" />
              </motion.button>
            </div>
          </div>
        </div>

        {/* MorphOrb slides out of the composer when the Sparkles button is pressed. */}
        <AnimatePresence initial={false}>
          {showAiAction && aiOpen ? (
            <motion.div
              key="morph-orb-panel"
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
              className="overflow-hidden"
            >
              <div className="px-5 pb-5 pt-1">
                <div className="overflow-hidden rounded-[18px] border border-border shadow-inner">
                  <MorphOrb
                    onSubmit={aiSubmit}
                    minThinkMs={900}
                    speed={1.15}
                  />
                </div>
              </div>
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>
    </div>
  );
}

export default AIChatCard;
