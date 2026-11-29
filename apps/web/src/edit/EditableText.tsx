import { useEffect, useRef, useState } from 'react';

/**
 * Text that reads like the rest of the inspector, with a dashed outline that says it can be
 * changed. The change is kept on Enter or when the field loses focus; Escape puts the old text
 * back.
 */
export function EditableText(props: {
  value: string;
  label: string;
  placeholder?: string;
  multiline?: boolean;
  className?: string;
  onCommit: (value: string) => void;
}) {
  const { value, onCommit } = props;
  const [text, setText] = useState(value);
  const cancelled = useRef(false);
  useEffect(() => setText(value), [value]);
  const commit = () => {
    if (cancelled.current) {
      cancelled.current = false;
      return;
    }
    if (text !== value) onCommit(text);
  };
  const cancel = (field: HTMLInputElement | HTMLTextAreaElement) => {
    cancelled.current = true;
    setText(value);
    field.blur();
  };
  const shared = {
    'aria-label': props.label,
    value: text,
    placeholder: props.placeholder,
    onBlur: commit,
    className: `-mx-1.5 block w-[calc(100%+12px)] rounded-md border border-dashed border-line bg-transparent px-1.5 py-0.5 text-inherit outline-none placeholder:text-text-3 hover:border-line-strong focus:border-solid focus:border-accent focus:bg-bg ${props.className ?? ''}`,
  };
  if (props.multiline) {
    return (
      <textarea
        {...shared}
        rows={3}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') cancel(event.currentTarget);
        }}
      />
    );
  }
  return (
    <input
      {...shared}
      onChange={(event) => setText(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
        if (event.key === 'Escape') cancel(event.currentTarget);
      }}
    />
  );
}

/**
 * The edit a field's new text makes: setting it, removing it when cleared (or when it says what
 * the field means anyway), or nothing when it did not change.
 */
export function fieldEdit(
  path: (string | number)[],
  text: string,
  current: string | undefined,
  fallback?: string,
):
  | { op: 'set'; path: (string | number)[]; value: string }
  | { op: 'remove'; path: (string | number)[] }
  | undefined {
  const value = text.trim();
  if (value === (current ?? '')) return undefined;
  if (value === '' || value === fallback) {
    return current === undefined ? undefined : { op: 'remove', path };
  }
  return { op: 'set', path, value };
}
