import React, { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { AlertCircle, CheckCircle2, Code2, ShieldCheck, Workflow } from 'lucide-react';
import { ShaPill } from '../../components/domain/ShaPill';
import { SopPipelineTrack } from '../../components/domain/SopPipelineTrack';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Drawer } from '../../components/ui/Drawer';
import { EmptyState } from '../../components/ui/EmptyState';
import { Textarea } from '../../components/ui/Input';
import { useToast } from '../../components/ui/Toast';
import type { TemplateValidationResult } from '../../lib/api';
import { useI18n } from '../../lib/i18n';
import type { WorkflowTemplate } from '../../lib/types';
import { useWorkspace } from '../../lib/workspace';

function parseContractDefinition(value: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(value);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Contract definition must be an encoded JSON object.');
  }
  return parsed as Record<string, unknown>;
}

export function TemplatesPage({ embedded = false }: { embedded?: boolean }): React.ReactElement {
  const { api, templates } = useWorkspace();
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const { pushToast } = useToast();
  const [inspectTemplate, setInspectTemplate] = useState<WorkflowTemplate | null>(null);
  const [validateOpen, setValidateOpen] = useState(false);
  const [definitionText, setDefinitionText] = useState('');
  const [validating, setValidating] = useState(false);
  const [validationResult, setValidationResult] = useState<TemplateValidationResult | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [registering, setRegistering] = useState(false);
  const [templateActionId, setTemplateActionId] = useState('');

  async function validateContract(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setValidating(true);
    setValidationError(null);
    setValidationResult(null);
    try {
      const definition = parseContractDefinition(definitionText);
      const result = await api.validateTemplate(definition);
      setValidationResult(result);
    } catch (err) {
      setValidationError(err instanceof Error ? err.message : t('errors.templateValidation'));
    } finally {
      setValidating(false);
    }
  }

  async function registerTemplate(): Promise<void> {
    setRegistering(true);
    setValidationError(null);
    try {
      const definition = parseContractDefinition(definitionText);
      await api.createTemplate(definition);
      await queryClient.invalidateQueries({ queryKey: ['templates'] });
      setValidateOpen(false);
      setDefinitionText('');
      setValidationResult(null);
      pushToast('ok', t('settings.templateCreated'));
    } catch (err) {
      setValidationError(err instanceof Error ? err.message : t('settings.templateCreateFailed'));
    } finally {
      setRegistering(false);
    }
  }

  async function toggleTemplateEnabled(template: WorkflowTemplate): Promise<void> {
    setTemplateActionId(template.id);
    try {
      await api.toggleTemplateEnabled(template.id, !(template.enabled ?? true));
      await queryClient.invalidateQueries({ queryKey: ['templates'] });
      pushToast('ok', t('settings.templateAvailabilityUpdated'));
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : t('settings.templateAvailabilityFailed'));
    } finally {
      setTemplateActionId('');
    }
  }

  return (
    <div className={embedded ? 'space-y-5' : 'p-6 max-w-[1440px] mx-auto space-y-5'}>
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
            {t('settings.workflowTemplates')}
          </h1>
          <p className="text-[12.5px] text-[var(--text-secondary)] mt-0.5">
            {t('settings.workflowDescription')}
          </p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            setValidationError(null);
            setValidationResult(null);
            setValidateOpen(true);
          }}
        >
          <ShieldCheck className="h-3.5 w-3.5" />
          {t('settings.validateTemplate')}
        </Button>
      </div>

      {templates.length === 0 ? (
        <EmptyState
          icon={Workflow}
          title={t('settings.workflowTemplates')}
          description={t('settings.workflowDescription')}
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
                    <Badge variant={(tpl.enabled ?? true) ? 'success' : 'neutral'}>
                      {(tpl.enabled ?? true) ? t('common.enabled') : t('common.disabled')}
                    </Badge>
                    {tpl.definition.maxRework !== undefined && (
                      <Badge variant="neutral" className="font-mono-tabular">
                        {t('settings.maxReworkLoops')}: {tpl.definition.maxRework}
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
                  <Button
                    size="sm"
                    variant="secondary"
                    loading={templateActionId === tpl.id}
                    onClick={() => void toggleTemplateEnabled(tpl)}
                  >
                    {(tpl.enabled ?? true) ? t('settings.disable') : t('settings.enable')}
                  </Button>
                  <Button size="sm" variant="secondary" onClick={() => setInspectTemplate(tpl)}>
                    <Code2 className="h-3.5 w-3.5" />
                    {t('settings.templateJson')}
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
        subtitle={t('settings.templateJson')}
        width="lg"
      >
        {inspectTemplate && (
          <pre className="rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-recessed)] p-4 text-[12px] font-mono-tabular overflow-x-auto leading-relaxed text-[var(--text-secondary)]">
            {JSON.stringify(inspectTemplate.definition, null, 2)}
          </pre>
        )}
      </Drawer>

      <Drawer
        open={validateOpen}
        onOpenChange={setValidateOpen}
        title={t('settings.validateTemplate')}
        subtitle={t('settings.workflowDescription')}
        width="lg"
      >
        <form onSubmit={(event) => void validateContract(event)} className="space-y-4">
          <div className="flex items-center gap-2">
            <Badge variant="attested">
              <ShieldCheck className="h-3 w-3" />
              {t('settings.validate')}
            </Badge>
            <Badge variant="neutral">{t('settings.noDragAndDrop')}</Badge>
          </div>

          <div>
            <label className="block text-[12px] text-[var(--text-secondary)] mb-1.5">
              {t('settings.templateJson')}
            </label>
            <Textarea
              className="font-mono-tabular min-h-[320px]"
              spellCheck={false}
              value={definitionText}
              onChange={(event) => setDefinitionText(event.target.value)}
              placeholder={'{\n  "name": "Verified Flow",\n  "nodes": [],\n  "edges": [],\n  "maxRework": 1\n}'}
              required
            />
          </div>

          {validationError && (
            <div className="flex items-start gap-2 rounded-[var(--radius-sm)] border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] px-3 py-2.5 text-[12px] text-[var(--status-danger-fg)]">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{validationError}</span>
            </div>
          )}

          {validationResult && (
            <div className="rounded-[var(--radius-sm)] border border-[var(--status-success-border)] bg-[var(--status-success-bg)] p-3.5 space-y-2.5">
              <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--status-success-fg)]">
                <CheckCircle2 className="h-4 w-4" />
                Valid {validationResult.slug} v{validationResult.version}
              </div>
              <div className="grid grid-cols-1 gap-2 text-[12px]">
                <div className="flex items-center gap-2">
                  <span className="w-24 text-[var(--text-muted)]">{t('common.description')}</span>
                  <ShaPill label="SHA" sha={validationResult.definitionSha} length={12} />
                </div>
                <div className="flex items-start gap-2">
                  <span className="w-24 shrink-0 text-[var(--text-muted)]">{t('runs.tasks')}</span>
                  <code className="font-mono-tabular text-[var(--text-primary)]">
                    {validationResult.entryNodeKeys.join(', ') || '(none)'}
                  </code>
                </div>
                <div className="flex items-start gap-2">
                  <span className="w-24 shrink-0 text-[var(--text-muted)]">{t('common.details')}</span>
                  <code className="font-mono-tabular text-[var(--text-primary)]">
                    {validationResult.topologicalOrder.join(' → ') || '(empty)'}
                  </code>
                </div>
              </div>
            </div>
          )}

          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setValidateOpen(false)}>
              {t('common.close')}
            </Button>
            <Button
              variant="secondary"
              loading={registering}
              onClick={() => void registerTemplate()}
            >
              {t('settings.registerTemplate')}
            </Button>
            <Button type="submit" variant="primary" loading={validating}>
              {t('settings.validate')}
            </Button>
          </div>
        </form>
      </Drawer>
    </div>
  );
}
