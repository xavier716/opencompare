import type { ReactNode } from 'react';
import type { PickerTarget } from './PathPicker.js';
import type { Field, OptionValue, Options } from './optionSpec.js';
import type { Tab } from './labels.js';

/**
 * The right-hand panel's contents: what to compare, the options, and a line or
 * two of guidance. Fields are described as data (see `optionSpec`), so this
 * only knows how to draw a field, not which fields exist.
 */

export function OptionsSection({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}): ReactNode {
  return (
    <section className="options-section">
      <h3>{title}</h3>
      {children}
    </section>
  );
}

export function OptionsNote({
  children,
  warning,
}: {
  children: ReactNode;
  /** Drawn as a warning: what it says involves writing files. */
  warning?: boolean | undefined;
}): ReactNode {
  return <p className={`options-note${warning ? ' warning' : ''}`}>{children}</p>;
}

interface SideProps {
  readonly label: string;
  readonly tag: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onBrowse: () => void;
  readonly onSubmit: () => void;
  readonly placeholder: string;
}

function SideField({
  label,
  tag,
  value,
  onChange,
  onBrowse,
  onSubmit,
  placeholder,
}: SideProps): ReactNode {
  return (
    <label className="side-field">
      <span className="side-tag">{tag}</span>
      <span className="side-input">
        <span className="side-label">{label}</span>
        <span className="side-row">
          <input
            value={value}
            onChange={(event) => onChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') onSubmit();
            }}
            placeholder={placeholder}
            spellCheck={false}
            aria-label={label}
          />
          <button
            type="button"
            className="ghost browse-button"
            onClick={onBrowse}
            title="在本机浏览并选择"
          >
            浏览…
          </button>
        </span>
      </span>
    </label>
  );
}

export function PathFields({
  tab,
  sides,
  left,
  right,
  base,
  onLeft,
  onRight,
  onBase,
  onBrowse,
  onSubmit,
}: {
  tab: Tab;
  sides: readonly [string, string];
  left: string;
  right: string;
  base?: string | undefined;
  onLeft: (value: string) => void;
  onRight: (value: string) => void;
  onBase?: ((value: string) => void) | undefined;
  onBrowse: (target: PickerTarget, kind: 'file' | 'dir') => void;
  onSubmit: () => void;
}): ReactNode {
  const kind: 'file' | 'dir' = tab === 'folders' || tab === 'sync' ? 'dir' : 'file';
  const placeholder = kind === 'dir' ? '文件夹路径' : '文件路径';
  return (
    <div className="paths">
      {onBase && (
        <SideField
          label="基准（可选）"
          tag="基"
          value={base ?? ''}
          onChange={onBase}
          onBrowse={() => onBrowse('base', 'file')}
          onSubmit={onSubmit}
          placeholder="共同的原始版本"
        />
      )}
      <SideField
        label={sides[0]}
        tag="左"
        value={left}
        onChange={onLeft}
        onBrowse={() => onBrowse('left', kind)}
        onSubmit={onSubmit}
        placeholder={placeholder}
      />
      <SideField
        label={sides[1]}
        tag="右"
        value={right}
        onChange={onRight}
        onBrowse={() => onBrowse('right', kind)}
        onSubmit={onSubmit}
        placeholder={placeholder}
      />
    </div>
  );
}

function FieldView({
  field,
  value,
  onChange,
  dynamicOptions,
}: {
  field: Field;
  value: OptionValue | undefined;
  onChange: (key: string, value: OptionValue) => void;
  /** Choices for a field whose values are only known at run time. */
  dynamicOptions: readonly { readonly value: string; readonly label: string }[];
}): ReactNode {
  if (field.kind === 'checkbox') {
    return (
      <label className="checkbox option-field">
        <input
          type="checkbox"
          checked={value === true}
          onChange={(event) => onChange(field.key, event.target.checked)}
        />
        <span>{field.label}</span>
        {field.hint && <small className="field-hint">{field.hint}</small>}
      </label>
    );
  }
  if (field.kind === 'select') {
    const choices = field.dynamic ? dynamicOptions : field.options;
    const known = choices.some((choice) => choice.value === value);
    return (
      <label className="option-field">
        <span>{field.label}</span>
        <select
          value={known ? String(value ?? '') : (field.default ?? '')}
          onChange={(event) => onChange(field.key, event.target.value)}
        >
          {field.emptyLabel !== undefined && <option value="">{field.emptyLabel}</option>}
          {choices.map((choice) => (
            <option key={choice.value} value={choice.value}>
              {choice.label}
            </option>
          ))}
        </select>
        {field.hint && <small className="field-hint">{field.hint}</small>}
      </label>
    );
  }
  return (
    <label className="option-field">
      <span>{field.label}</span>
      <input
        value={typeof value === 'string' ? value : ''}
        onChange={(event) => onChange(field.key, event.target.value)}
        placeholder={field.placeholder}
        spellCheck={false}
      />
      {field.hint && <small className="field-hint">{field.hint}</small>}
    </label>
  );
}

export function OptionsForm({
  fields,
  options,
  onChange,
  dynamicOptions = [],
}: {
  fields: readonly Field[];
  options: Options;
  onChange: (key: string, value: OptionValue) => void;
  dynamicOptions?: readonly { readonly value: string; readonly label: string }[];
}): ReactNode {
  if (fields.length === 0) return null;
  return (
    <div className="option-grid">
      {fields.map((field) => (
        <FieldView
          key={field.key}
          field={field}
          value={options[field.key]}
          onChange={onChange}
          dynamicOptions={dynamicOptions}
        />
      ))}
    </div>
  );
}
