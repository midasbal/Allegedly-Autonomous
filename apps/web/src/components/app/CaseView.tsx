'use client';

import { EvidenceColumn } from './EvidenceColumn';
import { Stage } from './Stage';
import { StepRail } from './StepRail';

/**
 * The case file: three zones. The rail (the eight steps as a timeline, a progress strip below 1024 px), the stage (only the
 * active step, large) and the evidence column (a dossier that fills as the case goes, a collapsible panel below 1024 px).
 */
export function CaseView() {
  return (
    <div className="cf">
      <StepRail />
      <Stage />
      <EvidenceColumn />
    </div>
  );
}
