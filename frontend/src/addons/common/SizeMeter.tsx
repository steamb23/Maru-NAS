// 크기와 막대를 나란히 보이는 표의 칸 내용이다(볼륨, 큰 파일). 막대는 목록에서 가장 큰 항목을 100%로 본다.
// 숫자가 같은 값을 알리므로 막대는 화면 읽기 프로그램에 숨긴다.
export function SizeMeter({ text, percent, warn = false }: { text: string; percent: number; warn?: boolean }) {
  return (
    <span className="size-meter">
      <span className="size-meter-text">{text}</span>
      <span className="meter" aria-hidden="true">
        {percent > 0 && <span className={warn ? 'meter-fill warn' : 'meter-fill'} style={{ width: `${percent}%` }} />}
      </span>
    </span>
  )
}
