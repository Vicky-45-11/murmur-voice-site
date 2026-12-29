// Browsers allow one speech recognition session per page: starting a second
// one aborts the first. Each component that dictates restarts its session when
// the browser ends it, so two of them would abort each other in a loop and
// neither would ever produce text. A lease makes the hand-over explicit: the
// newest owner wins and the previous owner is told to stand down for good.

type Evict = () => void;
let holder: { id: symbol; evict: Evict } | null = null;

export function claimRecognition(id: symbol, evict: Evict) {
  if (holder && holder.id !== id) {
    const previous = holder;
    holder = null;
    previous.evict();
  }
  holder = { id, evict };
}

export function releaseRecognition(id: symbol) {
  if (holder?.id === id) holder = null;
}

export function recognitionHolder() {
  return holder?.id ?? null;
}
