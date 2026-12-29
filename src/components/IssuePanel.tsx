import type { RecoveryAction, SpeechIssue } from '../speech/errors';

interface Props {
  issue: SpeechIssue;
  onAction: (action: RecoveryAction) => void;
  /** Actions that can't be offered right now (e.g. no server engine). */
  unavailable?: RecoveryAction[];
}

const LABELS: Record<RecoveryAction, string> = {
  retry: 'Try again',
  'mic-check': 'Check microphone',
  'switch-engine': 'Switch engine',
  upload: 'Upload audio instead',
  'open-tab': 'Open in a new tab',
  'change-language': 'Change language',
};

export default function IssuePanel({ issue, onAction, unavailable = [] }: Props) {
  const actions = issue.actions.filter((a) => !unavailable.includes(a));
  return (
    <div className="issue" role="alert">
      <div>
        <strong>{issue.title}</strong>
        <p>{issue.message}</p>
      </div>
      {actions.length > 0 && (
        <div className="issue-actions">
          {actions.map((action) =>
            action === 'open-tab' ? (
              <a key={action} className="btn btn-outline btn-sm" href={window.location.href} target="_blank" rel="noreferrer">
                {LABELS[action]}
              </a>
            ) : (
              <button key={action} type="button" className="btn btn-outline btn-sm" onClick={() => onAction(action)}>
                {LABELS[action]}
              </button>
            ),
          )}
        </div>
      )}
    </div>
  );
}
