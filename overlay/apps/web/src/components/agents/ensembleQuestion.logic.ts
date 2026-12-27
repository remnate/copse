import {
  buildPendingUserInputAnswers,
  type PendingUserInputDraftAnswer,
  type PendingUserInputQuestion,
} from "@t3tools/client-runtime/state/pending-user-input";
import { seedUserInputDraftAnswers } from "@t3tools/client-runtime/state/thread-requests";

export function acceptsText(question: PendingUserInputQuestion) {
  return (
    question.allowCustomAnswer !== false &&
    !(question.multiSelect && question.required && question.minSelections !== undefined)
  );
}

/** Only a single option pick can answer immediately. Typed answers always wait for Send. */
export function questionForm(
  questions: ReadonlyArray<PendingUserInputQuestion>,
  edits: Record<string, PendingUserInputDraftAnswer>,
  messageOnly: boolean,
) {
  const drafts: Record<string, PendingUserInputDraftAnswer> = seedUserInputDraftAnswers(
    questions,
    edits,
  );
  const single = questions.length === 1 ? questions[0] : undefined;
  const sendsAtOnce = single !== undefined && !single.multiSelect && single.options.length > 0;
  const answers = buildPendingUserInputAnswers(questions, drafts);
  // Message-mode requests require at least one reply. Native forms allow optional fields to be skipped.
  const blank = answers !== null && Object.values(answers).every((value) => value === "");
  return {
    drafts,
    answers: messageOnly && blank ? null : answers,
    sendsAtOnce,
    showSend: !sendsAtOnce || single.required === false || Boolean(drafts[single.id]?.customAnswer),
    skip: !messageOnly && blank,
  };
}
