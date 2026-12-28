import { CaffeineControl } from "../../../../caffeine"
import { DeviceQueries } from "../../../../machines/machines"
import { AgentStatusControl } from "./AgentStatusControl"
import { IssueReportControl } from "./IssueReportControl"
import { MachineStatusControl } from "./MachineStatusControl"

const SHOW_ISSUE_REPORT_IN_TITLE_BAR = false

/** Agents, machines and caffeine buttons for every view's top bar, set apart by a short divider. */
export function TitleBarSystemControls() {
  return (
    <>
      <span
        aria-hidden
        data-testid="title-bar-controls-divider"
        className="mx-1 inline-block h-4 w-px shrink-0 bg-border first:hidden"
      />
      {/* Own gap so the spacing is the same in every view, whatever the parent's gap. */}
      <div className="flex shrink-0 items-center gap-2">
        {SHOW_ISSUE_REPORT_IN_TITLE_BAR && <IssueReportControl placement="header" />}
        <AgentStatusControl />
        <DeviceQueries>
          <MachineStatusControl />
        </DeviceQueries>
        <CaffeineControl />
      </div>
    </>
  )
}
