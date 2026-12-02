import type { Problem } from '../lib/types'

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-6 first:mt-0">
      <h2 className="text-base font-semibold text-zinc-900 dark:text-white">{title}</h2>
      <div className="mt-2 text-sm leading-relaxed text-zinc-600 dark:text-zinc-300">
        {children}
      </div>
    </section>
  )
}

/**
 * Problem statement rendering, shared by the problem page and the
 * contest workspace: description, input/output format, constraints,
 * sample test cases, and tags.
 */
export function ProblemStatement({ problem }: { problem: Problem }) {
  return (
    <div className="rounded-xl border border-zinc-200 bg-white p-6 dark:border-zinc-800 dark:bg-zinc-900">
      <Section title="Description">
        <p className="whitespace-pre-wrap">{problem.description}</p>
      </Section>

      {problem.inputFormat && (
        <Section title="Input format">
          <p className="whitespace-pre-wrap">{problem.inputFormat}</p>
        </Section>
      )}

      {problem.outputFormat && (
        <Section title="Output format">
          <p className="whitespace-pre-wrap">{problem.outputFormat}</p>
        </Section>
      )}

      {problem.constraints && (
        <Section title="Constraints">
          <p className="whitespace-pre-wrap">{problem.constraints}</p>
        </Section>
      )}

      <Section title={`Sample test cases (${problem.sampleTestCases.length})`}>
        {problem.sampleTestCases.length === 0 ? (
          <p className="text-zinc-400 dark:text-zinc-500">
            No sample test cases have been added yet.
          </p>
        ) : (
          <div className="space-y-4">
            {problem.sampleTestCases.map((sample, index) => (
              <div
                key={index}
                className="rounded-lg border border-zinc-200 dark:border-zinc-800"
              >
                <div className="grid sm:grid-cols-2">
                  <div className="border-b border-zinc-200 px-4 py-3 sm:border-b-0 sm:border-r dark:border-zinc-800">
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                      Sample input {index + 1}
                    </h3>
                    <pre className="mt-2 overflow-x-auto whitespace-pre-wrap font-mono text-sm text-zinc-800 dark:text-zinc-200">
                      {sample.input}
                    </pre>
                  </div>
                  <div className="px-4 py-3">
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                      Sample output {index + 1}
                    </h3>
                    <pre className="mt-2 overflow-x-auto whitespace-pre-wrap font-mono text-sm text-zinc-800 dark:text-zinc-200">
                      {sample.output}
                    </pre>
                  </div>
                </div>
                {sample.explanation && (
                  <p className="border-t border-zinc-200 px-4 py-3 text-sm text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                    <span className="font-medium text-zinc-700 dark:text-zinc-300">
                      Explanation:{' '}
                    </span>
                    {sample.explanation}
                  </p>
                )}
              </div>
            ))}
          </div>
        )}
      </Section>

      {problem.tags.length > 0 && (
        <div className="mt-6 flex flex-wrap gap-2">
          {problem.tags.map((tag) => (
            <span
              key={tag}
              className="rounded-md bg-zinc-100 px-2 py-1 text-xs font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300"
            >
              {tag}
            </span>
          ))}
        </div>
      )}
    </div>
  )
}
