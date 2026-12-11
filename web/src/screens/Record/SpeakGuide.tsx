import { FIELD_CONFIG } from "@/lib/recordingPresentation";

/**
 * 녹음 중에 무엇을 말하면 되는지 보여 주는 키워드 안내.
 * 정리 항목 이름(도로 유형, 이전 동작, 대상 유형, 반응, 심각도)을 순서대로 보여 주고, 아래에 말할 수 있는 예시를 붙인다.
 * 보기 값은 정리 항목 설정(FIELD_CONFIG)을 그대로 써서 분류 보기와 어긋나지 않게 한다.
 */
const ROWS = [
  { label: FIELD_CONFIG.roadType.label, examples: FIELD_CONFIG.roadType.options },
  { label: FIELD_CONFIG.previousAction.label, examples: FIELD_CONFIG.previousAction.options },
  { label: FIELD_CONFIG.targetType.label, examples: FIELD_CONFIG.targetType.options.filter(option => option !== "미확인") },
  { label: FIELD_CONFIG.reaction.label, examples: FIELD_CONFIG.reaction.options },
  { label: "심각도", examples: ["위험했다", "조금 위험했다", "괜찮았다"] },
] as const;

export default function SpeakGuide({ dim }: { dim: boolean }) {
  return (
    <section aria-label="이렇게 말해 주세요" className={`w-full rounded-[20px] bg-white/[0.07] px-4 py-3 transition-opacity duration-300 ${dim ? "opacity-60" : "opacity-100"}`}>
      <p className="mb-1.5 text-[12px] font-bold text-white/60">이 순서로 말해 주세요</p>
      <ol className="space-y-1.5">
        {ROWS.map((row, index) => (
          <li key={row.label} className="flex items-baseline gap-2.5">
            <span className="w-5 shrink-0 text-[13px] font-extrabold text-kakao tabular-nums">{index + 1}</span>
            <span className="min-w-0 flex-1">
              <span className="text-[16px] font-extrabold">{row.label}</span>
              <span className="block truncate text-[12px] leading-[1.5] text-white/50 [@media(max-height:700px)]:hidden">{row.examples.join(", ")}</span>
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
