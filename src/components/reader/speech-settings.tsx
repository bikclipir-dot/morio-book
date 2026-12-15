import { useSettings } from "@/lib/store";

export function SpeechSettings() {
  const speechRate = useSettings((state) => state.speechRate);
  const setSpeechRate = useSettings((state) => state.setSpeechRate);

  return (
    <section className="space-y-3">
      <h3 className="text-xs font-medium text-muted">خواندن با صدا</h3>
      <div className="space-y-2 rounded-xl bg-bg px-3 py-3 shadow-[var(--shadow-border)]">
        <div className="flex items-center justify-between gap-3">
          <label htmlFor="speech-rate" className="text-sm font-medium">سرعت خوانش</label>
          <span className="min-w-12 text-end text-xs tabular-nums text-muted">{speechRate.toFixed(1)}×</span>
        </div>
        <input
          id="speech-rate"
          type="range"
          min="0.5"
          max="2"
          step="0.1"
          value={speechRate}
          onChange={(event) => setSpeechRate(Number(event.target.value))}
          className="w-full accent-[var(--accent)]"
          aria-valuetext={`${speechRate.toFixed(1)} برابر سرعت عادی`}
        />
        <div className="flex justify-between text-[11px] text-subtle"><span>آهسته</span><span>سریع</span></div>
        <p className="text-xs leading-relaxed text-subtle">خواندن متن با موتور گفتار داخلی مرورگر و صدای نصب‌شده روی دستگاه انجام می‌شود.</p>
      </div>
    </section>
  );
}
