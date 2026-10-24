import { useState } from 'react';
import type { Draft } from '@/types/chat.ts';
import { formatMissingNotices, formatScheduleDateTime } from '@/utils/formatScheduleSuggestion.ts';

type Props = {
  drafts: Draft[];
  disabled: boolean;
  onApprove: (ids: string[]) => void;
  onCancel: (id: string) => void;
  onEdit: (id: string) => void;
};

export function ScheduleConfirmationCard({ drafts, disabled, onApprove, onCancel, onEdit }: Props) {
  const [excluded, setExcluded] = useState(new Set<string>());
  const ready = drafts.filter(d => d.edit_state === 'editing' && d.event.status === 'ready');
  const selected = ready.filter(d => !excluded.has(d.event.draft_id));
  if (!drafts.length) return <p className="mt-2 text-xs opacity-60">この予定候補は期限または保存件数の上限により削除されました。</p>;
  return (
    <div className="mt-3 border-t border-base-300 pt-3">
      <ul className="flex flex-col gap-3">
        {drafts.map(draft => {
          const event = draft.event;
          const editing = draft.edit_state === 'editing';
          const uncertain = draft.registration === 'unknown';
          const canRegister = editing && event.status === 'ready';
          return (
            <li key={event.draft_id} className="text-sm">
              <div className="flex items-start gap-2">
                {canRegister && <input type="checkbox" className="checkbox checkbox-sm mt-1" aria-label={`${event.title}を登録対象にする`}
                  checked={!excluded.has(event.draft_id)} disabled={disabled}
                  onChange={() => setExcluded(old => {
                    const next = new Set(old);
                    if (next.has(event.draft_id)) next.delete(event.draft_id); else next.add(event.draft_id);
                    return next;
                  })} />}
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{event.title || 'タイトル未定'}</p>
                  <p className="text-xs">開始: {formatScheduleDateTime(event.start_at, event.all_day)}</p>
                  <p className="text-xs">終了: {formatScheduleDateTime(event.end_at, event.all_day, 'end')}</p>
                  {event.location && <p className="text-xs">場所: {event.location}</p>}
                  {event.description && <p className="text-xs">{event.description}</p>}
                  {event.context_notes && editing && <p className="text-xs opacity-70">補足: {event.context_notes}</p>}
                  {editing && formatMissingNotices(event.missing_fields).map(notice => <p key={notice} className="text-xs text-error">{notice}</p>)}
                  {editing && !!event.conflicts?.length && <p className="text-xs text-warning">既存の予定と重複: {event.conflicts.map(c => c.title).join('、')}</p>}
                  {!editing && <p className={draft.outcome === 'approved' ? 'text-success' : 'opacity-60'}>{draft.outcome === 'approved' ? '登録済み' : '取消済み'}</p>}
                  {draft.registration === 'failed' && <p role="alert" className="text-xs text-error">登録に失敗しました。内容を確認して再試行してください。</p>}
                  {uncertain && <p role="alert" className="text-xs text-warning">登録結果を確認できませんでした。「登録・再確認」で確認してください。重複して登録されることはありません。</p>}
                  {editing && <div className="mt-1 flex flex-wrap gap-1">
                    <button type="button" className="btn btn-ghost btn-xs" disabled={disabled || uncertain} onClick={() => onEdit(event.draft_id)}>この予定を修正</button>
                    <button type="button" className="btn btn-ghost btn-xs" disabled={disabled || uncertain} onClick={() => onCancel(event.draft_id)}>取消</button>
                  </div>}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
      {!!ready.length && <div className="mt-3 flex justify-end gap-2">
        {ready.length > 1 && <button type="button" className="btn btn-ghost btn-sm" disabled={disabled}
          onClick={() => setExcluded(selected.length === ready.length ? new Set(ready.map(d => d.event.draft_id)) : new Set())}>
          {selected.length === ready.length ? '選択を解除' : 'すべて選択'}
        </button>}
        <button type="button" className="btn btn-primary btn-sm" disabled={disabled || !selected.length}
          onClick={() => onApprove(selected.map(d => d.event.draft_id))}>
          {disabled ? '処理中…' : ready.some(d => d.registration === 'unknown') ? '登録・再確認' : `${selected.length}件を登録`}
        </button>
      </div>}
    </div>
  );
}
