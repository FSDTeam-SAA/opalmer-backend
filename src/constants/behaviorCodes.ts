// Numbered behavior codes teachers pick from (client request: "1 skipping,
// 2 fighting and so on"). The list beyond codes 1 and 2 is a starting set:
// confirm the final list with the client and edit it here only.
export type BehaviorState = 'positive' | 'neutral' | 'corrective' | 'negative';

export interface BehaviorCode {
  code: number;
  label: string;
  state: BehaviorState;
  severity: 'normal' | 'urgent';
}

export const BEHAVIOR_CODES: readonly BehaviorCode[] = Object.freeze([
  { code: 1, label: 'Skipping class', state: 'negative', severity: 'normal' },
  { code: 2, label: 'Fighting', state: 'negative', severity: 'urgent' },
  { code: 3, label: 'Disrespect', state: 'negative', severity: 'normal' },
  { code: 4, label: 'Disrupting class', state: 'negative', severity: 'normal' },
  { code: 5, label: 'Bullying', state: 'negative', severity: 'urgent' },
  { code: 6, label: 'Late to class', state: 'corrective', severity: 'normal' },
  { code: 7, label: 'Phone / device misuse', state: 'corrective', severity: 'normal' },
  { code: 8, label: 'Unprepared for class', state: 'corrective', severity: 'normal' },
  { code: 9, label: 'Dress code', state: 'corrective', severity: 'normal' },
  { code: 10, label: 'Great participation', state: 'positive', severity: 'normal' },
  { code: 11, label: 'Helping others', state: 'positive', severity: 'normal' },
  { code: 12, label: 'Excellent work', state: 'positive', severity: 'normal' },
  { code: 13, label: 'Improved behavior', state: 'positive', severity: 'normal' },
  { code: 99, label: 'Other', state: 'neutral', severity: 'normal' },
]);

export const findBehaviorCode = (value: unknown): BehaviorCode | undefined => {
  if (value === undefined || value === null || value === '') return undefined;
  const code = Number(value);
  return Number.isInteger(code) ? BEHAVIOR_CODES.find(item => item.code === code) : undefined;
};
