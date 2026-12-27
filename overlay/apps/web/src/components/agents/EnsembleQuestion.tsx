import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  buildPendingUserInputAnswers,
  isPendingUserInputOptionSelected,
  setPendingUserInputCustomAnswer,
  togglePendingUserInputOptionSelection,
  type PendingUserInputAnswer,
} from "@t3tools/client-runtime/state/pending-user-input";
import type { ThreadPendingUserInput } from "@t3tools/client-runtime/state/thread-requests";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT } from "gt-react";

import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { acceptsText, questionForm } from "./ensembleQuestion.logic";
import { editAnswer, useEnsembleDrafts } from "./ensembleSession";

/** Recovered answers can contain several paragraphs. Keep Enter as the form's send key. */
export function LeadMessageField({
  text,
  disabled,
  onChange,
}: {
  readonly text: string;
  readonly disabled: boolean;
  readonly onChange: (text: string) => void;
}) {
  const gt = useGT();
  const label = gt`Message the lead`;
  return (
    <textarea
      dir="auto"
      rows={1}
      value={text}
      disabled={disabled}
      aria-label={label}
      placeholder={label}
      className="field-sizing-content max-h-40 min-w-0 flex-1 resize-none border-0 bg-transparent text-sm text-foreground outline-none placeholder:text-placeholder"
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={(event) => {
        if (
          event.key !== "Enter" ||
          event.shiftKey ||
          event.defaultPrevented ||
          event.nativeEvent.isComposing ||
          event.keyCode === 229
        )
          return;
        event.preventDefault();
        if (!event.repeat && !disabled) event.currentTarget.form?.requestSubmit();
      }}
    />
  );
}

interface QuestionProps {
  readonly leadRef: ScopedThreadRef;
  readonly request: ThreadPendingUserInput;
  /** Short buttons in a row; what each one means moves to its tooltip. */
  readonly inline?: boolean;
  readonly disabled: boolean;
  readonly onAnswer: (answers: Record<string, PendingUserInputAnswer>) => void;
  readonly onDismiss: () => void;
}

export function EnsembleQuestion({
  leadRef,
  request,
  inline = false,
  disabled,
  onAnswer,
  onDismiss,
}: QuestionProps) {
  const gt = useGT();
  const { questions, requestId } = request;
  const edits = useEnsembleDrafts((store) => store.get(threadKey(leadRef))?.answers.get(requestId));
  const { drafts, sendsAtOnce, answers, showSend, skip } = questionForm(
    questions,
    edits ?? {},
    request.responseCapability === "message",
  );
  return (
    <div className="flex flex-col gap-3">
      {questions.map((question) => (
        <fieldset key={question.id} disabled={disabled} className="m-0 min-w-0 border-0 p-0">
          <legend dir="auto" className="mb-2 p-0 text-sm wrap-break-word whitespace-pre-line">
            {/* A previous team’s cards may still be visible when the lead proposes a new plan. */}
            {question.question}
            {question.required === false ? (
              <span className="ms-1 text-xs text-muted-foreground">{gt`Optional`}</span>
            ) : null}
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
                if (disabled) return;
                const draft = togglePendingUserInputOptionSelection(
                  question,
                  drafts[question.id],
                  value,
                );
                const next = { ...drafts, [question.id]: draft };
                editAnswer(leadRef, requestId, question.id, draft);
                const complete = sendsAtOnce ? buildPendingUserInputAnswers(questions, next) : null;
                if (complete !== null) onAnswer(complete);
              };
              return inline ? (
                <Button
                  key={value}
                  type="button"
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
                  type="button"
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
          {acceptsText(question) ? (
            <Textarea
              aria-label={question.question}
              placeholder={gt`Type your answer`}
              size="sm"
              rows={2}
              className={question.options.length > 0 ? "mt-2" : undefined}
              disabled={disabled}
              value={drafts[question.id]?.customAnswer ?? ""}
              onChange={(event) => {
                const value = event.currentTarget.value;
                editAnswer(
                  leadRef,
                  requestId,
                  question.id,
                  setPendingUserInputCustomAnswer(question, drafts[question.id], value),
                );
              }}
            />
          ) : null}
        </fieldset>
      ))}
      {showSend ? (
        <Button
          type="button"
          size="sm"
          className="self-start"
          disabled={disabled || answers === null}
          onClick={() => {
            if (!disabled && answers !== null) onAnswer(answers);
          }}
        >
          {skip ? gt`Skip for now` : <T>Send</T>}
        </Button>
      ) : null}
      {request.dismissible ? (
        <Button
          type="button"
          size="sm-multiline"
          variant="ghost"
          className="self-start"
          disabled={disabled}
          onClick={onDismiss}
        >
          {gt`Dismiss question without answering`}
        </Button>
      ) : null}
    </div>
  );
}
