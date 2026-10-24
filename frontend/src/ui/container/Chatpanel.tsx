import {
  ArrowUpIcon,
  ImageIcon,
  MicrophoneIcon,
  PlusIcon,
  StopIcon,
  XIcon,
} from "@phosphor-icons/react";
import { useRef } from "react";
import { useChat } from "@/hooks/useChat.ts";
import { useChatScroll } from "@/hooks/useChatScroll.ts";
import { useMultilineInput } from "@/hooks/useMultilineInput.ts";
import { useVoiceInput } from "@/hooks/useVoiceInput.ts";
import { Text } from "@/ui/common/Text.tsx";
import { ScheduleConfirmationCard } from "@/ui/container/chat/ScheduleConfirmationCard.tsx";

type ChatpanelProps = {
  userId: number;
  onEventCreated?: () => void;
};

export function Chatpanel({ userId, onEventCreated }: ChatpanelProps) {
  const chat = useChat({ userId, onEventCreated });
  const listRef = useChatScroll(chat.messages, chat.isSending);
  const { probeRef, isMultiline } = useMultilineInput(chat.message);
  const isComposerStacked = isMultiline || chat.pendingImage !== null;
  const voice = useVoiceInput(chat.message, chat.setMessage, chat.isChatOpen);
  const imageInputRef = useRef<HTMLInputElement>(null);

  return (
    <>
      <aside
        aria-hidden={!chat.isChatOpen}
        className={`order-2 flex min-h-0 min-w-0 flex-col overflow-hidden bg-secondary transition-all duration-300 ease-out lg:order-1 ${
          chat.isChatOpen
            ? "h-[45vh] w-full shrink-0 opacity-100 lg:h-full lg:w-[30%] lg:min-w-64"
            : "pointer-events-none h-0 w-full opacity-0 lg:h-full lg:w-0"
        }`}
      >
        <div className="flex shrink-0 items-center justify-end p-2">
          <button
            type="button"
            aria-label="チャットを閉じる"
            onClick={() => chat.setIsChatOpen(false)}
            className="btn btn-circle btn-ghost btn-md"
          >
            <XIcon
              size={50}
              color="var(--color-primary-content)"
              weight="light"
            />
          </button>
        </div>

        <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto p-4">
          <div className="flex flex-col gap-3" aria-busy={chat.isSending}>
            {chat.messages.map((msg, index) => {
              const imageUrl = msg.type === "text" ? msg.imageUrl : undefined;
              const messageDate = new Date(msg.createdAt);
              const previous = index > 0 ? chat.messages[index - 1] : undefined;
              const previousDate = previous
                ? new Date(previous.createdAt)
                : null;
              const isNewDay =
                !previousDate ||
                messageDate.toDateString() !== previousDate.toDateString();

              return (
                <div key={msg.id} className="w-full">
                  {isNewDay && (
                    <Text
                      as="p"
                      size="xs"
                      color="muted"
                      className="my-3 text-center"
                    >
                      {messageDate.toLocaleDateString("ja-JP", {
                        year: "numeric",
                        month: "long",
                        day: "numeric",
                      })}
                    </Text>
                  )}
                  <div
                    className={`chat w-full ${
                      msg.role === "user" ? "chat-end" : "chat-start"
                    }`}
                  >
                    <div
                      className={`chat-bubble inline-block max-w-[80%] bg-base-100 ${
                        imageUrl
                          ? "overflow-hidden p-1"
                          : "whitespace-pre-wrap break-words"
                      }`}
                    >
                      {imageUrl && (
                        <img
                          src={imageUrl}
                          alt="送信した画像"
                          className="block max-h-52 max-w-full rounded-[1.1rem] object-contain"
                        />
                      )}
                      {msg.text !== "" && (
                        <span
                          className={imageUrl ? "block px-3 py-2" : undefined}
                        >
                          {msg.text}
                        </span>
                      )}
                      {msg.type === "schedule_confirmation" && (
                        <ScheduleConfirmationCard
                          drafts={chat.drafts.filter(d => msg.draftIds.includes(d.event.draft_id))}
                          disabled={chat.isSending}
                          onApprove={ids => void chat.approveDrafts(ids)}
                          onCancel={id => void chat.cancelDraft(id)}
                          onEdit={chat.startEditing}
                        />
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
            {chat.hiddenDrafts.length > 0 && (
              <div className="rounded-box border border-base-300 p-3">
                <p className="text-sm font-medium">編集中の予定</p>
                <ScheduleConfirmationCard drafts={chat.hiddenDrafts} disabled={chat.isSending}
                  onApprove={ids => void chat.approveDrafts(ids)} onCancel={id => void chat.cancelDraft(id)} onEdit={chat.startEditing} />
              </div>
            )}
            {chat.clarification && (
              <div className="rounded-box border border-base-300 p-3" role="group" aria-label="修正する予定を選択">
                <p className="text-sm">どの予定を変更しますか？</p>
                <p className="my-2 text-xs opacity-70">{chat.clarification.request}</p>
                <div className="flex flex-wrap gap-2">
                  {chat.clarification.candidateIds.map(id => {
                    const draft = chat.drafts.find(d => d.event.draft_id === id);
                    return draft && <button key={id} type="button" className="btn btn-sm" disabled={chat.isSending}
                      onClick={() => void chat.chooseTarget(id)}>{draft.event.title || 'タイトル未定'}{draft.event.start_at ? `（${new Date(draft.event.start_at).toLocaleString('ja-JP')}）` : ''}</button>;
                  })}
                  <button type="button" className="btn btn-ghost btn-sm" disabled={chat.isSending} onClick={() => void chat.dismissClarification()}>この修正をやめる</button>
                </div>
              </div>
            )}
            {chat.isSending && (
              <div className="chat chat-start w-full">
                <div className="chat-bubble inline-block max-w-[80%] bg-base-100">
                  処理しています…
                </div>
              </div>
            )}
          </div>
        </div>

        {(chat.notice || chat.storageWarning) && <div role="status" className="px-3 py-1 text-xs">{chat.notice}{chat.storageWarning && <p className="text-warning">{chat.storageWarning}</p>}</div>}
        {chat.target && <div className="flex items-center justify-between px-3 py-1 text-sm">
          <span>修正対象: {chat.target.event.title || 'タイトル未定'}</span>
          <button type="button" className="btn btn-ghost btn-xs" disabled={chat.isSending} onClick={chat.clearTarget}>解除</button>
        </div>}
        {chat.inputTooLong && <p role="alert" className="px-3 text-xs text-error">入力は4,000文字以内にしてください。</p>}
        <div className="flex shrink-0 items-end gap-2 border-t border-base-300 p-2">
          <div
            className={`relative flex min-w-0 flex-1 rounded-3xl bg-base-100 ${
              isComposerStacked ? "flex-col" : "items-end"
            }`}
          >
            <div
              ref={probeRef}
              aria-hidden
              className="pointer-events-none invisible absolute left-0 top-0 w-[calc(100%-4.5rem)] whitespace-pre-wrap break-words px-4 py-2 text-base leading-6"
            >
              {chat.message || " "}
            </div>
            {chat.pendingImage && (
              <div className="relative w-fit px-3 pt-3">
                <img
                  src={chat.pendingImage.url}
                  alt="添付した画像"
                  className="block max-h-28 max-w-[12rem] rounded-2xl object-contain"
                />
                <button
                  type="button"
                  aria-label="画像の添付をやめる"
                  disabled={chat.isSending}
                  onClick={chat.clearPendingImage}
                  className="btn btn-circle btn-xs absolute -right-1 -top-0 bg-base-300"
                >
                  <XIcon size={14} weight="bold" />
                </button>
              </div>
            )}
            <div
              className={`grid min-w-0 ${isComposerStacked ? "w-full" : "flex-1"} flez flez-col content-center`}
            >
              <textarea
                aria-label="メッセージ"
                rows={1}
                className="col-start-1 row-start-1 h-full max-h-40 min-h-12 w-full resize-none overflow-y-auto bg-transparent px-4 py-3 text-base leading-6 caret-chat outline-none "
                value={chat.message}
                onChange={(e) => chat.setMessage(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" || e.shiftKey) return;
                  if (e.nativeEvent.isComposing) return;
                  e.preventDefault();
                  if (
                    (chat.message.trim() === "" &&
                      chat.pendingImage === null) ||
                    chat.isSending ||
                    voice.listening
                  )
                    return;
                  voice.endSession();
                  void chat.sendMessage();
                }}
              />
              <div
                aria-hidden
                className="invisible col-start-1 row-start-1 max-h-40 min-h-12 overflow-hidden whitespace-pre-wrap break-words px-4 py-3 text-base leading-6"
              >
                {chat.message || " "}
                {"\n"}
              </div>
            </div>
            <div
              className={`flex shrink-0 items-center justify-end gap-1 pr-2 ${
                isComposerStacked ? "pb-1" : "py-1"
              } `}
            >
              <button
                type="button"
                aria-label={voice.listening ? "音声入力を停止" : "音声入力"}
                aria-pressed={voice.listening}
                disabled={
                  !voice.browserSupportsSpeechRecognition ||
                  !voice.isMicrophoneAvailable
                }
                onClick={voice.toggleListening}
                className="btn btn-circle btn-ghost btn-xs "
              >
                {voice.listening ? (
                  <StopIcon
                    size={32}
                    weight="fill"
                    color="var(--color-primary-content)"
                  />
                ) : (
                  <MicrophoneIcon
                    size={32}
                    weight="light"
                    color="var(--color-primary-content)"
                  />
                )}
              </button>
              <input
                ref={imageInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
                className="hidden"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (file) chat.attachImage(file);
                }}
              />
              <button
                type="button"
                aria-label="画像を添付"
                disabled={chat.isSending}
                onClick={() => imageInputRef.current?.click()}
                className="btn btn-circle btn-ghost btn-xs"
              >
                <ImageIcon
                  size={32}
                  weight="light"
                  color="var(--color-primary-content)"
                />
              </button>
            </div>
          </div>
          <button
            type="button"
            aria-label="送信"
            onClick={() => {
              voice.endSession();
              void chat.sendMessage();
            }}
            disabled={
              (chat.message.trim() === "" && chat.pendingImage === null) ||
              chat.inputTooLong ||
              chat.isSending ||
              voice.listening
            }
            className={`btn btn-circle btn-lg ${
              voice.listening ? "bg-gray-400" : "bg-[var(--color-chat)]"
            }`}
          >
            <ArrowUpIcon
              size={30}
              color="var(--color-primary-content)"
              weight="light"
            />
          </button>
        </div>
      </aside>

      {!chat.isChatOpen && (
        <button
          type="button"
          aria-label="チャットを開く"
          onClick={() => chat.setIsChatOpen(true)}
          className="btn btn-circle btn-lg absolute bottom-4 right-4 z-50 flex items-center justify-center bg-[var(--color-chat)] lg:right-auto lg:left-4"
        >
          <PlusIcon
            size={32}
            color="var(--color-primary-content)"
            weight="light"
          />
        </button>
      )}
    </>
  );
}
