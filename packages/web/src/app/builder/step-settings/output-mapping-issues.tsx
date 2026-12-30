import {
  FlowTrigger,
  flowStructureUtil,
  OutputMappingIssue,
  outputReferenceValidator,
} from '@activepieces/shared';
import { t } from 'i18next';
import { AlertTriangle, CircleAlert } from 'lucide-react';
import { createContext, useContext } from 'react';

export function OutputMappingIssues({
  issues,
  trigger,
}: {
  issues: OutputMappingIssue[];
  trigger?: FlowTrigger;
}) {
  if (!issues.length) return null;
  return (
    <ul className="flex flex-col gap-2 text-sm">
      {issues.map((issue, index) => {
        const blocking = issue.severity === 'error';
        const Icon = blocking ? CircleAlert : AlertTriangle;
        const name =
          trigger &&
          flowStructureUtil.getStep(issue.consumer, trigger)?.displayName;
        return (
          <li
            key={index}
            className="flex items-start gap-2 wrap-anywhere"
            role={blocking ? 'alert' : 'status'}
          >
            <Icon
              aria-hidden="true"
              className={
                blocking
                  ? 'size-4 shrink-0 text-danger-11'
                  : 'size-4 shrink-0 text-warning-11'
              }
            />
            <div>
              <div className="font-medium">
                {name && name !== issue.consumer
                  ? `${name} (${issue.consumer})`
                  : issue.consumer}
                {issue.edgeId && ` · ${t('Repeat While')} ${issue.edgeId}`}
                {' · '}
                {inputLabel(issue.input)}
              </div>
              <div className={blocking ? 'text-danger-11' : 'text-gray-11'}>
                {message(issue)}
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

export function OperandIssues({ name }: { name: string }) {
  const issues = useContext(OperandIssueContext);
  const path = name.replace(/\.(\d+)(?=\.|$)/g, '[$1]');
  return (
    <OutputMappingIssues
      issues={issues.filter(
        (issue) =>
          issue.input === (issue.edgeId ? 'repeatWhile.' + path : path),
      )}
    />
  );
}

function inputLabel(input: string) {
  if (input === 'repeatWhile.delayBeforeIteration.value')
    return t('Delay before iteration');
  const condition =
    /^(?:repeatWhile|settings\.branches\[(\d+)\])\.conditions\[(\d+)\]\[(\d+)\]\.(firstValue|secondValue)$/.exec(
      input,
    );
  if (!condition) return input.replace(/^settings\.(input\.)?/, '');
  const [, branch, group, index, operand] = condition;
  return [
    branch && t('Branch {number}', { number: Number(branch) + 1 }),
    t('Group {group}, condition {number}', {
      group: Number(group) + 1,
      number: Number(index) + 1,
    }),
    operand === 'firstValue' ? t('First value') : t('Second value'),
  ]
    .filter(Boolean)
    .join(' · ');
}

function message(issue: OutputMappingIssue) {
  const output = outputReferenceValidator.origin(issue);
  switch (issue.reason) {
    case 'type':
      return t('{output} returns {actual}. This input requires {expected}.', {
        output,
        actual: issue.actual,
        expected: issue.expected,
      });
    case 'scope':
      return t('{output} is outside the available workflow path.', { output });
    case 'computed':
      return t(
        'Check the expression using {output}. Its result can only be verified at runtime.',
        { output },
      );
    case 'shape':
      return t(
        'This mapping uses all selected fields in {output}. Changing the selection changes its contents.',
        { output },
      );
    case 'unavailable':
      return t(
        '{output} is unavailable. Select the field or update the mapping.',
        { output },
      );
  }
}

export const OperandIssueContext = createContext<OutputMappingIssue[]>([]);
