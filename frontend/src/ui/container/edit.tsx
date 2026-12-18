import { useLayoutEffect, useRef } from "react";

const editClass =
  "rounded-lg w-full focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)] focus:border-[var(--color-chat)]";

const clamp = (v: string, max?: number) =>
  max ? Array.from(v).slice(0, max).join("") : v;
function CharCount({ value, max }: { value: string; max: number }) {
  return (
    <div className="text-right text-xs opacity-60">
      {Array.from(value).length}/{max}
    </div>
  );
}

function AutoTextarea({
  value,
  onChange,
  maxLength,
  className = "",
}: {
  value: string;
  onChange: (v: string) => void;
  maxLength?: number;
  className?: string;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    const border = el.offsetHeight - el.clientHeight;
    const next = Math.max(40, el.scrollHeight + border);
    el.style.height = `${Math.min(next, 100)}px`; // ← 100が上限の高さ
  }, [value]);

  return (
    <textarea
      ref={ref}
      value={value}
      rows={1}
      maxLength={maxLength}
      className={className}
      onChange={(e) => onChange(clamp(e.target.value, maxLength))}
    />
  );
}

export function EditableInput({
  value,
  onChange,
  editing,
  multiline = false,
  maxLength,
}: {
  value: string;
  onChange: (v: string) => void;
  editing: boolean;
  multiline?: boolean;
  maxLength?: number;
}) {
  if (multiline) {
    return editing ? (
      <>
        <AutoTextarea
          value={value}
          onChange={onChange}
          maxLength={maxLength}
          className={
            "textarea textarea-bordered rounded-lg w-full min-h-10 py-[9px] leading-[22px] resize-none max-h-[100px] overflow-y-auto focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)] focus:border-[var(--color-chat)]"
          }
        />
        {maxLength && <CharCount value={value} max={maxLength} />}
      </>
    ) : (
      <div className="w-full break-words whitespace-pre-wrap ">{value}</div>
    );
  }

  return (
    <>
      <input
        type="text"
        value={value}
        readOnly={!editing}
        maxLength={maxLength}
        className={
          editing
            ? `input input-bordered ${editClass}`
            : "rounded-lg w-full cursor-default bg-transparent outline-none focus:outline-none"
        }
        onChange={(e) => onChange(clamp(e.target.value, maxLength))}
      />
      {editing && maxLength && <CharCount value={value} max={maxLength} />}
    </>
  );
}
