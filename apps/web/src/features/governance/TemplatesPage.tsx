import React, { useState } from 'react';
import { Code2, Workflow } from 'lucide-react';
import { ShaPill } from '../../components/domain/ShaPill';
import { SopPipelineTrack } from '../../components/domain/SopPipelineTrack';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Drawer } from '../../components/ui/Drawer';
import { EmptyState } from '../../components/ui/EmptyState';
import type { WorkflowTemplate } from '../../lib/types';
import { useWorkspace } from '../../lib/workspace';

export function TemplatesPage(): React.ReactElement {
  const { templates } = useWorkspace();
  const [inspectTemplate, setInspectTemplate] = useState<WorkflowTemplate | null>(null);

  return (
    <div className="p-6 max-w-[1440px] mx-auto space-y-5">
      <div>
        <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
          Declarative SOP Templates
        </h1>
        <p className="text-[12.5px] text-[var(--text-secondary)] mt-0.5">
          Versioned, non-Turing-complete workflow blueprints verified via Kahn&apos;s topological sort with bounded
          failure loops. Strictly read-only inspection.
        </p>
      </div>

      {templates.length === 0 ? (
        <EmptyState
          icon={Workflow}
          title="No SOP workflow templates loaded"
          description="Registered workflow templates from the Control Plane will appear here."
        />
      ) : (
        <div className="space-y-3.5">
          {templates.map((tpl) => (
            <div key={tpl.id} className="surface-card p-5 space-y-4">
              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-[15px] font-semibold font-mono-tabular text-[var(--text-primary)]">
                      {tpl.slug}
                    </h2>
                    <Badge variant="info" className="font-mono-tabular">
                      v{tpl.version}
                    </Badge>
                    {tpl.definition.maxRework !== undefined && (
                      <Badge variant="neutral" className="font-mono-tabular">
                        max_rework={tpl.definition.maxRework}
                      </Badge>
                    )}
                  </div>
                  <p className="text-[12.5px] text-[var(--text-secondary)] mt-1">
                    {tpl.definition.name}
                    {tpl.definition.description ? ` — ${tpl.definition.description}` : ''}
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  {tpl.definitionSha && <ShaPill label="DEF" sha={tpl.definitionSha} length={10} />}
                  <Button size="sm" variant="secondary" onClick={() => setInspectTemplate(tpl)}>
                    <Code2 className="h-3.5 w-3.5" />
                    Inspect Contract
                  </Button>
                </div>
              </div>

              <div className="pt-2 border-t border-[var(--border-subtle)]">
                <SopPipelineTrack nodes={tpl.definition.nodes} edges={tpl.definition.edges} />
              </div>
            </div>
          ))}
        </div>
      )}

      <Drawer
        open={Boolean(inspectTemplate)}
        onOpenChange={(open) => !open && setInspectTemplate(null)}
        title={inspectTemplate ? `${inspectTemplate.slug} (v${inspectTemplate.version})` : ''}
        subtitle="Read-only declarative SOP contract (JSON)"
        width="lg"
      >
        {inspectTemplate && (
          <pre className="rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-recessed)] p-4 text-[12px] font-mono-tabular overflow-x-auto leading-relaxed text-[var(--text-secondary)]">
            {JSON.stringify(inspectTemplate.definition, null, 2)}
          </pre>
        )}
      </Drawer>
    </div>
  );
}
