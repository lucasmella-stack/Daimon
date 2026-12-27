import { useState } from "react";

import type { StudyOutlineNode, StudyQuizQuestion, StudyResult } from "../../app/projectsApi";
import { KIND_LABEL } from "./studyKinds";

/** Lo armado: el resumen con sus ideas, el esquema anidado o el cuestionario para contestar. */
export function StudyResultView({ result }: { result: StudyResult }) {
  return (
    <section aria-label={`${KIND_LABEL[result.kind]} de ${result.document}`} className="py-6 first:pt-0">
      <p className="mb-3 font-mono text-2xs uppercase tracking-widest text-ink-faint">
        {KIND_LABEL[result.kind]} · {result.document}
        {result.truncated && " · se leyó el principio del documento"}
      </p>
      {result.kind === "summary" && (
        <>
          <h3 className="font-display text-xl font-semibold text-ink">{result.artifact.title}</h3>
          <p className="mt-2 text-sm leading-6 text-ink-soft">{result.artifact.summary}</p>
          <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-ink-soft">
            {result.artifact.key_points.map((point, index) => (
              <li key={index}>{point}</li>
            ))}
          </ul>
        </>
      )}
      {result.kind === "outline" && (
        <>
          <h3 className="font-display text-xl font-semibold text-ink">{result.artifact.title}</h3>
          <OutlineList nodes={result.artifact.sections} />
        </>
      )}
      {result.kind === "quiz" && (
        <ol className="space-y-5">
          {result.artifact.questions.map((question, index) => (
            <QuizQuestionView key={index} number={index + 1} question={question} />
          ))}
        </ol>
      )}
    </section>
  );
}

function OutlineList({ nodes }: { nodes: StudyOutlineNode[] }) {
  return (
    <ul className="mt-2 space-y-1 border-l border-divider pl-4 text-sm text-ink-soft">
      {nodes.map((node, index) => (
        <li key={index}>
          {node.title}
          {node.children.length > 0 && <OutlineList nodes={node.children} />}
        </li>
      ))}
    </ul>
  );
}

/** Una pregunta: se elige una opción y se ve si era la correcta, con el porqué. */
function QuizQuestionView({ number, question }: { number: number; question: StudyQuizQuestion }) {
  const [picked, setPicked] = useState<number | null>(null);
  return (
    <li>
      <p className="text-sm font-medium text-ink">
        {number}. {question.question}
      </p>
      <div role="radiogroup" aria-label={`Pregunta ${number}`} className="mt-2 space-y-1">
        {question.options.map((option, index) => {
          const right = picked !== null && index === question.answer;
          const wrong = picked === index && index !== question.answer;
          return (
            <button
              key={index}
              type="button"
              role="radio"
              aria-checked={picked === index}
              disabled={picked !== null}
              onClick={() => setPicked(index)}
              data-verdict={right ? "right" : wrong ? "wrong" : undefined}
              className={`block w-full rounded-lg px-3 py-1.5 text-left text-sm transition ${
                right ? "bg-emerald-400/15 text-emerald-300" : wrong ? "bg-rose-400/15 text-rose-300" : "text-ink-soft hover:bg-field"
              }`}
            >
              {option}
            </button>
          );
        })}
      </div>
      {picked !== null && question.explanation && <p className="mt-2 text-xs text-ink-muted">{question.explanation}</p>}
    </li>
  );
}
