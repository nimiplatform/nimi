import React, { forwardRef, type TextareaHTMLAttributes } from 'react';
import { cn, type FieldTone } from '../design-tokens.js';
import { FIELD_DANGER_FOCUS_WITHIN_CLASS_NAME, FIELD_FOCUS_WITHIN_CLASS_NAME } from '../a11y/focus.js';

type TextareaFieldProps = TextareaHTMLAttributes<HTMLTextAreaElement> & {
  tone?: FieldTone;
  textareaClassName?: string;
};

export const TextareaField = forwardRef<HTMLTextAreaElement, TextareaFieldProps>(function TextareaField(
  { tone = 'default', className, textareaClassName, ...rest },
  ref,
) {
  // Per P-DESIGN-015: tone="danger" auto-sets aria-invalid="true" on the inner control.
  // Explicit caller value always wins.
  const callerAriaInvalid = rest['aria-invalid'];
  const resolvedAriaInvalid = callerAriaInvalid !== undefined
    ? callerAriaInvalid
    : tone === 'danger' ? true : undefined;
  const { 'aria-invalid': _omitAriaInvalid, ...textareaRest } = rest;

  return (
    <label
      className={cn(
        'flex rounded-[var(--nimi-radius-field)] border border-[var(--nimi-field-border)] bg-[var(--nimi-field-bg)] text-[var(--nimi-field-text)] transition-[border-color,box-shadow] duration-[var(--nimi-motion-fast)] has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-[var(--nimi-opacity-disabled)]',
        FIELD_FOCUS_WITHIN_CLASS_NAME,
        tone === 'quiet' && 'border-transparent bg-transparent',
        tone === 'danger' && cn('nimi-field--danger border-[var(--nimi-status-danger)]', FIELD_DANGER_FOCUS_WITHIN_CLASS_NAME),
        className,
      )}
    >
      <textarea
        ref={ref}
        aria-invalid={resolvedAriaInvalid}
        className={cn(
          'min-h-[var(--nimi-sizing-textarea-min-height)] w-full resize-y bg-transparent px-3 py-2 outline-none focus:outline-none focus-visible:outline-none placeholder:text-[var(--nimi-field-placeholder)]',
          textareaClassName,
        )}
        {...textareaRest}
      />
    </label>
  );
});
