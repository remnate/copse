import {
  buildPendingUserInputAnswers,
  isPendingUserInputOptionSelected,
  togglePendingUserInputOptionSelection,
  type PendingUserInputAnswer,
  type PendingUserInputDraftAnswer,
} from "@t3tools/client-runtime/state/pending-user-input";
import type { ThreadPendingUserInput } from "@t3tools/client-runtime/state/thread-requests";
import { T } from "gt-react";
import { useState } from "react";

import { Button } from "../ui/button";
import { questionText } from "./ensemble.logic";

/** The lead's open question. One choice sends at once; several wait for Send. */
export function EnsembleQuestion({
  request,
  inline = false,
  disabled,
  onAnswer,
}: {
  readonly request: ThreadPendingUserInput;
  /** Short buttons in a row; what each one means moves to its tooltip. */
  readonly inline?: boolean;
  readonly disabled: boolean;
  readonly onAnswer: (answers: Record<string, PendingUserInputAnswer>) => void;
}) {
  const [drafts, setDrafts] = useState<Record<string, PendingUserInputDraftAnswer>>({});
  const { questions } = request;
  const sendsAtOnce = questions.length === 1 && !questions[0]!.multiSelect;
  const answers = buildPendingUserInputAnswers(questions, drafts);
  return (
    <div className="flex flex-col gap-3">
      {questions.map((question) => (
        <fieldset key={question.id} disabled={disabled} className="m-0 min-w-0 border-0 p-0">
          <legend dir="auto" className="mb-2 p-0 text-sm wrap-break-word whitespace-pre-line">
            {questionText(question.question)}
          </legend>
          <div className={inline ? "flex flex-wrap gap-2" : "flex flex-col gap-1.5"}>
            {question.options.map((option, index) => {
              const value = option.value ?? option.label;
              const selected = isPendingUserInputOptionSelected(
                question,
                drafts[question.id],
                value,
              );
              const pick = () => {
                const draft = togglePendingUserInputOptionSelection(
                  question,
                  drafts[question.id],
                  value,
                );
                const next = { ...drafts, [question.id]: draft };
                setDrafts(next);
                const complete = sendsAtOnce ? buildPendingUserInputAnswers(questions, next) : null;
                if (complete !== null) onAnswer(complete);
              };
              return inline ? (
                <Button
                  key={value}
                  size="sm"
                  variant={index === 0 ? "default" : "outline"}
                  title={option.description}
                  aria-pressed={sendsAtOnce ? undefined : selected}
                  disabled={disabled}
                  onClick={pick}
                >
                  {option.label}
                </Button>
              ) : (
                <Button
                  key={value}
                  size="sm-multiline"
                  variant={selected ? "secondary" : "outline"}
                  aria-pressed={sendsAtOnce ? undefined : selected}
                  disabled={disabled}
                  className="w-full justify-start text-left"
                  onClick={pick}
                >
                  <span className="flex min-w-0 flex-col gap-0.5 py-0.5">
                    <span dir="auto">{option.label}</span>
                    {option.description === option.label ? null : (
                      <span dir="auto" className="text-xs font-normal text-muted-foreground">
                        {option.description}
                      </span>
                    )}
                  </span>
                </Button>
              );
            })}
          </div>
        </fieldset>
      ))}
      {sendsAtOnce ? null : (
        <Button
          size="sm"
          className="self-start"
          disabled={disabled || answers === null}
          onClick={() => {
            if (answers !== null) onAnswer(answers);
          }}
        >
          <T>Send</T>
        </Button>
      )}
    </div>
  );
}
