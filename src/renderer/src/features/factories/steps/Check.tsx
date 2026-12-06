/** A tick box with a title and one line under it. Used for options inside an opened row or action. */
export function Check({ label, description, checked, disabled, onChange }: { label: string; description: string; checked: boolean; disabled?: boolean; onChange(on: boolean): void }) {
  return (
    <label className="opt">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="opt__text">
        <span className="opt__label">{label}</span>
        <span className="opt__description">{description}</span>
      </span>
    </label>
  )
}
