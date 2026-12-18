import { useRef, useState } from "react";
import { useSession } from "./queries";
import { patientSessionScope } from "./patient-cache.helpers";
import type { CardChangeReview } from "./phif-card-change.functions";

// Async responses captured before a session switch are never displayed in the new session.
export function useCardChangeQueue() {
  const session = useSession();
  const scope = session.isError ? null : patientSessionScope(session.data);
  const generation = useRef({ scope, value: 0 });
  if (generation.current.scope !== scope) generation.current = { scope, value: generation.current.value + 1 };
  const epoch = generation.current.value;
  const [queue, setQueue] = useState<{ epoch: number; rows: CardChangeReview[] }>({ epoch: -1, rows: [] });
  const setRows = (rows: CardChangeReview[]) => setQueue({ epoch, rows });
  return [scope && queue.epoch === epoch ? queue.rows : [], setRows] as const;
}
