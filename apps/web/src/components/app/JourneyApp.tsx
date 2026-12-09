// The case file used to be one component here. Its handlers now live in case-context.tsx and its layout in CaseView.tsx
// (the rail, the stage and the evidence column). This name stays so that older references keep working.
export { CaseView as JourneyApp } from './CaseView';
