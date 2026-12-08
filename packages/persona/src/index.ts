export const BOT_NAME = 'Camarada Ho Chi Miau';

export const PERSONA_INTENSITIES = ['off', 'light', 'full'] as const;
export type PersonaIntensity = (typeof PERSONA_INTENSITIES)[number];

export const DEFAULT_PERSONA_INTENSITY: PersonaIntensity = 'full';

export function isPersonaIntensity(value: unknown): value is PersonaIntensity {
  return typeof value === 'string' && (PERSONA_INTENSITIES as readonly string[]).includes(value);
}

export { CARD_RULE, renderCard } from './card.ts';
export { DEFAULT_ICON, ICON_RULES, iconFor, type IconRule } from './icons.ts';
export {
  actionFlavor,
  actionMessage,
  errorMessage,
  failureMessage,
  isSensitive,
  panelText,
  type FailureOptions,
  type PanelEvent,
  type PanelText,
} from './panel.ts';
export {
  alertLabels,
  batchHeader,
  cardHeader,
  changeLines,
  factLines,
  isNoop,
  offsetLabel,
  resultMessage,
  type ActionResult,
  type MessageFormat,
  type ResultTask,
} from './results.ts';
export {
  healthAlertMessage,
  reminderActionReply,
  reminderMessage,
  summaryMessage,
  type HealthAlertInput,
  type HealthAlertType,
  type ReminderActionInput,
  type ReminderActionView,
  type ReminderInput,
  type ReminderType,
  type SummaryMemberCount,
  type SummaryMessageInput,
  type SummaryTodayItem,
  type SummaryType,
} from './reminders.ts';
