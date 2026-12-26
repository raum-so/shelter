import { TechnicalDetails, useExpertMode } from '@/components/ExpertMode';
import { Help } from '@/components/Help';
import { projectHelp } from '@/components/project-help';
import { SectionTabs } from '@/components/SectionTabs';
import { ProjectPin } from '@/components/ProjectPin';
import { ProjectMark } from '@/components/ProjectMark';
import { ProjectModel } from "@/components/services/ProjectModel";
import { useModels } from "@/components/services/ModelList";
import { ProjectDatabase } from "@/components/services/ProjectDatabase";
import { SupabaseConnections } from "@/components/services/SupabaseConnections";
import { ExternalCustomerDomains } from "../components/ExternalDomains";
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { motion } from 'motion/react';
import {
  AlertTriangle,
  ArrowLeft,
  Box,
  CheckCircle2,
  ChevronRight,
  Cloud,
  Clock3,
  Copy,
  ExternalLink,
  GitBranch,
  GitCommitHorizontal,
  Globe2,
  KeyRound,
  LoaderCircle,
  Pencil,
  Plus,
  Rocket,
  Save,
  ShieldAlert,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { api } from '../api/client';
import { NavigationGuard } from '../components/NavigationGuard';
import { CpuLimitControl, MemoryLimitControl } from '../components/ResourceLimitControl';
import { formatMemoryLimit, memoryLimitBytes } from '../utils/resource-limits';
import { FieldGroup } from '../components/ui/field';
import { ProjectGitHubConnection } from '../components/ProjectGitHubConnection';
import { ProjectPullRequestPreviews } from '../components/ProjectPullRequestPreviews';
import { ProjectPreviewCard } from '../components/ProjectPreviewCard';
import { ProjectObservabilityTab } from '../components/ProjectObservabilityTab';
import { ProjectAnalyticsTab } from '../components/analytics/ProjectAnalyticsTab';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { EnvironmentImportDialog } from '../components/EnvironmentImportDialog';
import { StaticBasePathControl } from '../components/StaticBasePathControl';
import { Button, ErrorState, Field, PageIntro, SelectField, Skeleton, StatusBadge } from '../components/ui';
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from '../components/ui/alert';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogMedia,
  AlertDialogTitle,
} from '../components/ui/alert-dialog';
import { Badge } from '../components/ui/badge';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '../components/ui/card';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '../components/ui/empty';
import { Input } from '../components/ui/input';
import { Label } from '../components/ui/label';
import { RadioGroup, RadioGroupItem } from '../components/ui/radio-group';
import { Tabs, TabsContent } from '../components/ui/tabs';
import type { Domain, EnvironmentVariable, Project } from '../types';
import { formatDate, formatDuration, formatRelative } from '../utils/format';
import {
  activeDeploymentStates,
  configuredGitBranch,
  deploymentAutomaticRecovery,
  deploymentSourceLabel,
  withQueuedDeployment,
} from '../utils/deployment';
import { staticBasePathError } from '../utils/static-base-path';
import { domainHostname, isValidSubdomain, normalizeSubdomain, type DomainMode } from '../utils/domain';
import { mergeEnvironmentVariables } from '../utils/environment-import';
import {
  isFileStorageProject,
  projectRuntimeKind,
  usesManagedFileStorageRuntime,
} from '../utils/project-runtime';
import { cn } from '@/lib/utils';
import { BRAND_NAME } from '../lib/brand';
import { localize, useI18n } from '@/i18n';

type ProjectTab =
  | 'overview'
  | 'observability'
  | 'analytics'
  | 'deployments'
  | 'previews'
  | 'domains'
  | 'environment'
  | 'settings';

type ProjectBuildType = 'auto' | 'dockerfile' | 'node' | 'static';

interface ProjectSettingsDraft {
  name: string;
  repositoryUrl: string;
  repositoryBranch: string;
  rootDirectory: string;
  buildType: ProjectBuildType;
  dockerfilePath: string;
  port: string;
  healthcheckPath: string;
  staticBasePath: string | null;
  memoryLimit: string;
  cpuLimit: string;
}

const projectTabs: ProjectTab[] = [
  'overview',
  'observability',
  'analytics',
  'deployments',
  'previews',
  'domains',
  'environment',
  'settings',
];
const reservedEnvironmentKeys = new Set(['PORT', 'HOSTNAME', 'NODE_ENV']);
const MAX_ENVIRONMENT_VARIABLES = 200;
const MAX_ENVIRONMENT_KEY_LENGTH = 100;
const MAX_ENVIRONMENT_VALUE_LENGTH = 65_536;
const MAX_ENVIRONMENT_BYTES = 256 * 1024;
const utf8Encoder = new TextEncoder();

function isProjectTab(value: string | null): value is ProjectTab {
  return Boolean(value && projectTabs.includes(value as ProjectTab));
}

function safeUrl(hostname?: string) {
  if (!hostname) return undefined;
  return /^https?:\/\//i.test(hostname) ? hostname : `https://${hostname}`;
}

function displayRepository(url?: string) {
  if (!url) return localize('Direct upload', 'Direkt-Upload');
  return url.replace(/^https?:\/\//, '').replace(/\.git$/, '');
}

function displayBuildType(project: Project) {
  if (projectRuntimeKind(project) === 'files') return localize('File storage', 'Dateiablage');
  if (project.currentDeployment?.runtimeDescription) return project.currentDeployment.runtimeDescription;
  if (project.buildType === 'auto' && project.sourceType === 'upload' && project.currentDeployment?.internalPort === 8080) {
    return localize('Static distribution', 'Statische Distribution');
  }
  const labels: Record<string, string> = {
    auto: localize('Automatic', 'Automatisch'),
    dockerfile: 'Dockerfile',
    node: 'Node.js / Next.js',
    static: localize('Static website', 'Statische Website'),
  };
  return labels[project.buildType ?? ''] ?? project.framework ?? project.buildType ?? localize('Automatic', 'Automatisch');
}

function projectSettingsDraft(project: Project): ProjectSettingsDraft {
  return {
    name: project.name,
    repositoryUrl: project.repositoryUrl ?? '',
    repositoryBranch: project.branch ?? project.repositoryBranch ?? 'main',
    rootDirectory: project.rootDirectory ?? '.',
    buildType: (project.buildType as ProjectBuildType | undefined) ?? 'auto',
    dockerfilePath: project.dockerfilePath ?? 'Dockerfile',
    port: String(project.port ?? 3000),
    healthcheckPath: project.healthcheckPath ?? '/',
    staticBasePath: project.staticBasePath ?? null,
    memoryLimit: project.memoryLimit ?? '1g',
    cpuLimit: project.cpuLimit ?? '1.0',
  };
}

function isRelativeProjectPath(value: string) {
  const normalized = value.replaceAll('\\', '/');
  return Boolean(normalized) && !normalized.startsWith('/') && !normalized.split('/').includes('..');
}

function repositoryUrlError(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:') return localize('The repository must be reachable over HTTPS.', 'Das Repository muss über HTTPS erreichbar sein.');
    if (url.username || url.password) return localize('Credentials cannot be included in the repository URL.', 'Zugangsdaten dürfen nicht in der Repository-URL stehen.');
    return undefined;
  } catch {
    return localize('Enter a complete HTTPS URL.', 'Gib eine vollständige HTTPS-URL ein.');
  }
}

function memoryLimitError(value: string, maximum = 64 * 1024 ** 3) {
  const normalized = value.trim();
  if (!/^\d+(?:\.\d+)?[bkmgBKMG]?$/.test(normalized)) return localize('Example: 512m or 2g.', 'Beispiel: 512m oder 2g.');
  const bytes = memoryLimitBytes(normalized) ?? 0;
  return bytes < 64 * 1024 ** 2 || bytes > maximum
    ? localize('Use at least 64 MB and stay within the server capacity.', 'Verwende mindestens 64 MB und bleibe innerhalb der Serverkapazität.')
    : undefined;
}

function availabilityMessage(reason?: string, fallback?: string) {
  const messages: Record<string, string> = {
    AVAILABLE: localize('This hostname is available in Cloudflare.', 'Dieser Hostname ist in Cloudflare frei.'),
    INVALID_HOSTNAME: localize('The hostname is invalid.', 'Der Hostname ist ungültig.'),
    ZONE_NOT_FOUND: localize('No active Cloudflare zone was found for this hostname.', 'Für diesen Hostname wurde keine aktive Cloudflare-Zone gefunden.'),
    PANEL_DOMAIN_RESERVED: localize('This hostname is already used by the Shelter panel.', 'Dieser Hostname wird bereits vom Shelter-Panel verwendet.'),
    SHELTER_DOMAIN_ASSIGNED: localize('This hostname is already connected to a Shelter project.', 'Dieser Hostname ist bereits mit einem Shelter-Projekt verbunden.'),
    PORTSMITH_DOMAIN_ASSIGNED: localize('This hostname is already connected to a Shelter project.', 'Dieser Hostname ist bereits mit einem Shelter-Projekt verbunden.'),
    CLOUDFLARE_DNS_RECORD_EXISTS: localize('A DNS record for this hostname already exists in Cloudflare.', 'Für diesen Hostname existiert bereits ein DNS-Eintrag in Cloudflare.'),
    ZONE_MISMATCH: localize('This hostname belongs to another, more specific Cloudflare zone. Select that domain from the list.', 'Dieser Hostname gehört zu einer anderen, spezifischeren Cloudflare-Zone. Wähle diese Domain in der Liste aus.'),
    available: localize('This hostname is available in Cloudflare.', 'Dieser Hostname ist in Cloudflare frei.'),
    dns_record_exists: localize('A DNS record for this hostname already exists in Cloudflare.', 'Für diesen Hostname existiert bereits ein DNS-Eintrag in Cloudflare.'),
    cloudflare_dns_exists: localize('A DNS record for this hostname already exists in Cloudflare.', 'Für diesen Hostname existiert bereits ein DNS-Eintrag in Cloudflare.'),
    local_domain_exists: localize('This hostname is already connected to a Shelter project.', 'Dieser Hostname ist bereits mit einem Shelter-Projekt verbunden.'),
    hostname_in_use: localize('This hostname is already connected to a Shelter project.', 'Dieser Hostname ist bereits mit einem Shelter-Projekt verbunden.'),
    panel_domain: localize('This hostname is already used by the Shelter panel.', 'Dieser Hostname wird bereits vom Shelter-Panel verwendet.'),
    invalid_hostname: localize('The hostname is invalid.', 'Der Hostname ist ungültig.'),
    invalid: localize('The hostname is invalid.', 'Der Hostname ist ungültig.'),
    zone_not_found: localize('No active Cloudflare zone was found for this hostname.', 'Für diesen Hostname wurde keine aktive Cloudflare-Zone gefunden.'),
    zone_inactive: localize('The Cloudflare zone is not active.', 'Die Cloudflare-Zone ist nicht aktiv.'),
    cloudflare_unavailable: localize('Cloudflare could not check availability right now.', 'Cloudflare konnte die Verfügbarkeit gerade nicht prüfen.'),
  };
  return (reason && messages[reason]) || fallback || localize('This hostname is unavailable.', 'Dieser Hostname ist nicht verfügbar.');
}

function unavailabilityTitle(reason?: string) {
  if (reason === 'INVALID_HOSTNAME' || reason === 'invalid_hostname' || reason === 'invalid') {
    return localize('Hostname is invalid', 'Hostname ist ungültig');
  }
  if (reason === 'ZONE_MISMATCH') return localize('Another Cloudflare zone is required', 'Andere Cloudflare-Zone erforderlich');
  if (reason === 'ZONE_NOT_FOUND' || reason === 'zone_not_found' || reason === 'zone_inactive') {
    return localize('Cloudflare zone not found', 'Cloudflare-Zone nicht gefunden');
  }
  return localize('Hostname is already in use', 'Hostname ist bereits belegt');
}

export function ProjectPage() {
  const { id = '' } = useParams();
  return <ProjectWorkspace key={id} id={id} />;
}

function ProjectWorkspace({ id }: { id: string }) {
  const { t, locale } = useI18n();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedTab = searchParams.get('tab');
  const activeTab: ProjectTab = isProjectTab(requestedTab) ? requestedTab : 'overview';
  const [subdomain, setSubdomain] = useState('');
  const [domainMode, setDomainMode] = useState<DomainMode>('subdomain');
  const [selectedZoneId, setSelectedZoneId] = useState('');
  const [debouncedHostname, setDebouncedHostname] = useState('');
  const [debouncedZoneId, setDebouncedZoneId] = useState('');
  const [domainFormOpen, setDomainFormOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteConfirmation, setDeleteConfirmation] = useState('');
  const [deleteRequestPending, setDeleteRequestPending] = useState(false);
  const [domainToRemove, setDomainToRemove] = useState<Domain>();
  const [domainToReplace, setDomainToReplace] = useState<Domain>();
  const [environmentRemovalIndex, setEnvironmentRemovalIndex] = useState<number>();
  const [environment, setEnvironment] = useState<EnvironmentVariable[]>([]);
  const [githubSettingsDirty, setGithubSettingsDirty] = useState(false);
  const [previewSettingsDirty, setPreviewSettingsDirty] = useState(false);
  const [settings, setSettings] = useState<ProjectSettingsDraft>({
    name: '',
    repositoryUrl: '',
    repositoryBranch: 'main',
    rootDirectory: '.',
    buildType: 'auto',
    dockerfilePath: 'Dockerfile',
    port: '3000',
    healthcheckPath: '/',
    staticBasePath: null,
    memoryLimit: '1g',
    cpuLimit: '1.0',
  });
  const environmentInitialized = useRef('');
  const settingsInitialized = useRef('');
  const deletionFailureFocused = useRef(false);
  const deleteConfirmationRef = useRef<HTMLInputElement>(null);

  const setActiveTab = useCallback((tab: ProjectTab, replace = false) => {
    const next = new URLSearchParams(searchParams);
    if (tab === 'overview') next.delete('tab');
    else next.set('tab', tab);
    setSearchParams(next, { replace });
    // Tab presses already have focus. For links inside a panel, restore focus
    // to the chosen tab without moving the page as users switch sections.
    window.requestAnimationFrame(() => {
      const current = document.querySelector<HTMLElement>('#project-tabs [role="tab"][aria-selected="true"]');
      if (current && current !== document.activeElement) current.focus();
    });
  }, [searchParams, setSearchParams]);

  const projectQuery = useQuery({
    queryKey: ['project', id],
    queryFn: () => api.project(id),
    enabled: Boolean(id),
    refetchInterval: (query) => {
      if (deleteRequestPending) return false;
      const currentProject = query.state.data;
      return currentProject?.status === 'deploying'
        || currentProject?.preview?.status === 'pending'
        || activeDeploymentStates.has(currentProject?.currentDeployment?.status ?? '')
        ? 4_000
        : 20_000;
    },
  });
  const project = projectQuery.data;
  const { expert } = useExpertMode();
  const help = projectHelp(t);
  const [showAdvanced, setAdvancedSettings] = useState<boolean>();
  const advancedSettings = showAdvanced ?? expert;
  const resourcesQuery = useQuery({ queryKey: ['project-resources', id], queryFn: () => api.projectResources(id), enabled: Boolean(id) && activeTab === 'settings' && advancedSettings, refetchInterval: 15_000 });
  const capacity = resourcesQuery.data?.capacity;
  const maximumMemory = Math.max(memoryLimitBytes(project?.memoryLimit ?? '1g') ?? 0, capacity?.memory.totalBytes ?? 64 * 1024 ** 3);
  const maximumCpu = Math.max(Number(project?.cpuLimit ?? '1'), capacity?.cpu.totalCores ?? 64);
  const memoryBudget = capacity ? Math.floor(capacity.memory.maximumBytes / 1024 ** 2) : undefined;
  const cpuBudget = capacity ? Math.floor(capacity.cpu.maximumCores * 100) / 100 : undefined;
  const memoryCopy = (bytes: number) => formatMemoryLimit(`${bytes}b`, locale);

  const deletionFailed = project?.status === 'deletion_failed' || project?.deletionStatus === 'failed';
  const deployments = project?.deployments ?? [];
  const latestDeployment = project?.currentDeployment ?? deployments[0];
  const uncertain = latestDeployment?.status === 'failed' &&
    deploymentAutomaticRecovery(latestDeployment).status === 'failed';
  const manualDeployBranch = project ? configuredGitBranch(project) : 'main';
  const deploymentActive = project?.status === 'deploying'
    || activeDeploymentStates.has(project?.currentDeployment?.status ?? '');
  const supportsStaticBasePath = Boolean(
    project
    && project.buildType !== 'node'
    && project.buildType !== 'dockerfile',
  );
  const settingsSupportsStaticBasePath = settings.buildType !== 'node' && settings.buildType !== 'dockerfile';
  const fileStorage = Boolean(project && isFileStorageProject(project));
  const models = useModels(!!project && !fileStorage && !deletionFailed && (activeTab === 'overview' || activeTab === 'settings'));
  const boundModel = models.data?.models?.find(model => model.bindings.some(binding => binding.projectId === id));
  const managedFileStorageRuntime = project
    ? usesManagedFileStorageRuntime(project, settings.buildType)
    : false;
  const settingsStaticBasePathError = settingsSupportsStaticBasePath && settings.staticBasePath !== null
    ? staticBasePathError(settings.staticBasePath)
    : undefined;
  const zonesQuery = useQuery({
    queryKey: ['cloudflare-zones'],
    queryFn: ({ signal }) => api.cloudflareZones(signal),
    enabled: activeTab === 'domains',
    staleTime: 5 * 60_000,
    retry: false,
  });
  const zones = zonesQuery.data ?? [];
  const selectedZone = zones.find((zone) => zone.id === selectedZoneId);
  const normalizedSubdomain = normalizeSubdomain(subdomain);
  const subdomainValid = isValidSubdomain(normalizedSubdomain);
  const candidateHostname = domainHostname(domainMode, selectedZone?.name, normalizedSubdomain);

  const availabilityQuery = useQuery({
    queryKey: ['cloudflare-hostname-availability', debouncedHostname, debouncedZoneId],
    queryFn: ({ signal }) => api.checkCloudflareHostname(debouncedHostname, debouncedZoneId, signal),
    enabled: Boolean(debouncedHostname && debouncedZoneId),
    retry: false,
    staleTime: 10_000,
  });

  useEffect(() => {
    document.title = project ? `${project.name} · ${BRAND_NAME}` : `${t('Project', 'Projekt')} · ${BRAND_NAME}`;
  }, [project, t]);

  useEffect(() => {
    if (!project) return;
    if (settingsInitialized.current === project.id) return;
    settingsInitialized.current = project.id;
    setSettings(projectSettingsDraft(project));
  }, [project]);

  useEffect(() => {
    const keys = project?.environmentKeys ?? [];
    const signature = `${project?.id}:${keys.join('|')}`;
    if (project && environmentInitialized.current !== signature) {
      environmentInitialized.current = signature;
      setEnvironment(keys.map((key) => ({ key, value: undefined })));
    }
  }, [project]);

  useEffect(() => {
    if (deletionFailed && !deletionFailureFocused.current) {
      deletionFailureFocused.current = true;
      setActiveTab('settings', true);
    }
  }, [deletionFailed, setActiveTab]);

  useEffect(() => {
    if (project && ((activeTab === 'previews' && (project.sourceType !== 'git' || fileStorage))
      || (activeTab === 'analytics' && fileStorage))) {
      setActiveTab('overview', true);
    }
  }, [activeTab, fileStorage, project, setActiveTab]);

  useEffect(() => {
    if (zones.length === 0) {
      setSelectedZoneId('');
      return;
    }
    if (!zones.some((zone) => zone.id === selectedZoneId)) setSelectedZoneId(zones[0]?.id ?? '');
  }, [selectedZoneId, zones]);

  useEffect(() => {
    setDebouncedHostname('');
    setDebouncedZoneId('');
    if (activeTab !== 'domains' || !candidateHostname) return undefined;
    const timer = window.setTimeout(() => {
      setDebouncedHostname(candidateHostname);
      setDebouncedZoneId(selectedZoneId);
    }, 400);
    return () => window.clearTimeout(timer);
  }, [activeTab, candidateHostname, selectedZoneId]);

  const invalidateProject = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ['project', id] });
    queryClient.invalidateQueries({ queryKey: ['projects'] });
    queryClient.invalidateQueries({ queryKey: ['overview'] });
  }, [id, queryClient]);

  const deploy = useMutation({
    mutationFn: (staticBasePath?: string | null) => api.deployProject(id, staticBasePath),
    onSuccess: (queued) => {
      queryClient.setQueryData(['deployment', queued.id], queued);
      queryClient.setQueryData<Project | undefined>(['project', id], (current) => (
        current ? withQueuedDeployment(current, queued) : current
      ));
      invalidateProject();
      toast.success(t('Deployment queued', 'Deployment eingereiht'), {
        description: project?.sourceType === 'git'
          ? t('The current state of “{branch}” is fetched fresh from the repository.', 'Der aktuelle Stand von „{branch}“ wird frisch aus dem Repository geladen.', { branch: manualDeployBranch })
          : t('The build starts as soon as the build service is available.', 'Der Build startet, sobald der Build-Dienst frei ist.'),
      });
      navigate(`/projects/${id}/deployments/${queued.id}`);
    },
    onError: (error) => toast.error(t('Deployment could not be started', 'Die Veröffentlichung konnte nicht gestartet werden'), {
      description: error instanceof Error ? error.message : t('Please try again.', 'Bitte versuche es erneut.'),
    }),
  });
  const addDomain = useMutation({
    mutationFn: async (next: { hostname: string; zoneId: string; replaceDomainId?: string }) => {
      const domain = await api.addDomain(id, next.hostname, next.zoneId);
      if (next.replaceDomainId) {
        try {
          await api.removeDomain(id, next.replaceDomainId);
        } catch (error) {
          throw new Error(t(
            'The new domain {domain} is active, but the previous domain could not be removed: {error}',
            'Die neue Domain {domain} ist aktiv, aber die bisherige Domain konnte nicht entfernt werden: {error}',
            { domain: domain.hostname, error: error instanceof Error ? error.message : t('Unknown error', 'Unbekannter Fehler') },
          ));
        }
      }
      return domain;
    },
    onSuccess: (domain) => {
      setSubdomain('');
      setDomainMode('subdomain');
      setDebouncedHostname('');
      setDebouncedZoneId('');
      setDomainFormOpen(false);
      setDomainToReplace(undefined);
      queryClient.removeQueries({ queryKey: ['cloudflare-hostname-availability'] });
      void queryClient.invalidateQueries({ queryKey: ['project-domains', id] });
      invalidateProject();
      toast.success(t('Domain connected', 'Domain verbunden'), { description: domain.hostname });
    },
    onError: () => {
      invalidateProject();
      queryClient.invalidateQueries({ queryKey: ['cloudflare-hostname-availability'] });
    },
  });
  const removeDomain = useMutation({
    mutationFn: (domainId: string) => api.removeDomain(id, domainId),
    onSuccess: () => {
      setDomainToRemove(undefined);
      toast.success(t('Domain removed', 'Domain entfernt'));
    },
    onSettled: () => {
      invalidateProject();
      queryClient.invalidateQueries({ queryKey: ['cloudflare-hostname-availability'] });
      queryClient.invalidateQueries({ queryKey: ['project-domains', id] });
    },
  });
  const deleteProject = useMutation({
    mutationFn: (confirmation: string) => api.deleteProject(id, confirmation),
    onMutate: async () => {
      setDeleteRequestPending(true);
      await queryClient.cancelQueries({ queryKey: ['project', id] });
    },
    onSuccess: () => {
      queryClient.removeQueries({ queryKey: ['project', id] });
      queryClient.invalidateQueries({ queryKey: ['projects'] });
      queryClient.invalidateQueries({ queryKey: ['overview'] });
      toast.success(t('Project cleanup started', 'Projekt-Cleanup gestartet'));
      navigate('/projects', { replace: true });
    },
    onError: invalidateProject,
    onSettled: () => setDeleteRequestPending(false),
  });
  const saveEnvironment = useMutation({
    mutationFn: () => api.updateEnvironment(
      id,
      environment
        .map(({ key, value }) => ({ key: key.trim(), value: value === '' ? undefined : value }))
        .filter(({ key }) => Boolean(key)),
    ),
    onSuccess: () => {
      invalidateProject();
      setEnvironment((current) => current.map((variable) => ({ key: variable.key, value: undefined })));
      toast.success(t('Environment saved', 'Umgebung gespeichert'), {
        description: fileStorage
          ? t('Saved for later. Your files stay unchanged.', 'Für später gespeichert. Deine Dateien bleiben unverändert.')
          : t('Your app will use these values the next time you publish it.', 'Deine App übernimmt die Werte bei der nächsten Veröffentlichung.'),
      });
    },
  });
  const saveSettings = useMutation({
    mutationFn: () => api.updateProject(id, {
      name: settings.name.trim(),
      repositoryUrl: project?.sourceType === 'git' && !project.github ? settings.repositoryUrl.trim() : undefined,
      repositoryBranch: project?.sourceType === 'git' && !project.github ? settings.repositoryBranch.trim() : undefined,
      rootDirectory: settings.rootDirectory.trim(),
      buildType: settings.buildType,
      dockerfilePath: settings.dockerfilePath.trim(),
      port: managedFileStorageRuntime ? undefined : Number(settings.port),
      healthcheckPath: managedFileStorageRuntime ? undefined : settings.healthcheckPath.trim(),
      staticBasePath: settingsSupportsStaticBasePath ? settings.staticBasePath : null,
      memoryLimit: settings.memoryLimit.trim(),
      cpuLimit: settings.cpuLimit.trim(),
    }),
    onSuccess: (updated) => {
      queryClient.setQueryData(['project', id], updated);
      settingsInitialized.current = updated.id;
      setSettings(projectSettingsDraft(updated));
      invalidateProject();
      toast.success(t('Project saved', 'Projekt gespeichert'), { description: t('Build changes apply to the next deployment.', 'Build-Änderungen gelten ab der nächsten Veröffentlichung.') });
    },
    onError: (error) => toast.error(t('Project could not be saved', 'Projekt konnte nicht gespeichert werden'), {
      description: error instanceof Error ? error.message : t('Please try again.', 'Bitte versuche es erneut.'),
    }),
  });

  const primaryDomain = project?.domains?.find(domain => domain.isPrimary);
  const primaryUrl = primaryDomain
    ? (primaryDomain.status === 'active' ? safeUrl(primaryDomain.hostname) : undefined)
    : safeUrl(project?.domains?.find(domain => domain.status === 'active' && !domain.redirectToDomainId)?.hostname)
      ?? (!project?.domains?.length ? project?.url : undefined);
  const environmentErrors = useMemo(() => {
    const knownKeys = new Set(project?.environmentKeys ?? []);
    const keys = environment.map((variable) => variable.key.trim());
    return environment.map((variable, index) => {
      const key = variable.key.trim();
      if (!key) return t('The variable name is missing.', 'Der Variablenname fehlt.');
      if (key.length > MAX_ENVIRONMENT_KEY_LENGTH) return t('The variable name may contain at most {count} characters.', 'Der Variablenname darf höchstens {count} Zeichen lang sein.', { count: MAX_ENVIRONMENT_KEY_LENGTH });
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) return t('Begin with a letter or underscore; A–Z, 0–9, and _ are allowed.', 'Beginne mit Buchstabe oder Unterstrich; erlaubt sind A–Z, 0–9 und _.');
      if (reservedEnvironmentKeys.has(key)) return t('{key} is managed by Shelter.', '{key} wird von Shelter verwaltet.', { key });
      if (keys.indexOf(key) !== index) return t('This variable name occurs more than once.', 'Dieser Variablenname ist doppelt vorhanden.');
      if ((variable.value?.length ?? 0) > MAX_ENVIRONMENT_VALUE_LENGTH) return t('The value may contain at most {count} characters.', 'Der Wert darf höchstens {count} Zeichen lang sein.', { count: MAX_ENVIRONMENT_VALUE_LENGTH.toLocaleString(locale === 'de' ? 'de-DE' : 'en-US') });
      if (!knownKeys.has(key) && variable.value === undefined) return t('A value is required for a new variable.', 'Für eine neue Variable ist ein Wert erforderlich.');
      if (!knownKeys.has(key) && variable.value === '') return t('A value is required for a new variable.', 'Für eine neue Variable ist ein Wert erforderlich.');
      return undefined;
    });
  }, [environment, locale, project?.environmentKeys, t]);
  const environmentKnownBytes = useMemo(() => environment.reduce((total, variable) => (
    total
    + utf8Encoder.encode(variable.key).byteLength
    + utf8Encoder.encode(variable.value ?? '').byteLength
    + 2
  ), 0), [environment]);
  const environmentGlobalError = environment.length > MAX_ENVIRONMENT_VARIABLES
    ? t('At most {count} variables are allowed.', 'Es sind höchstens {count} Variablen erlaubt.', { count: MAX_ENVIRONMENT_VARIABLES })
    : environmentKnownBytes > MAX_ENVIRONMENT_BYTES
      ? t('The entered variables may total at most 256 KiB.', 'Die eingegebenen Variablen dürfen zusammen höchstens 256 KiB groß sein.')
      : undefined;
  const environmentValid = environmentErrors.every((error) => !error) && !environmentGlobalError;
  const environmentDirty = useMemo(() => {
    const original = project?.environmentKeys ?? [];
    if (environment.length !== original.length) return true;
    return environment.some((variable, index) => variable.key !== original[index] || variable.value !== undefined);
  }, [environment, project?.environmentKeys]);
  const settingsErrors = useMemo(() => {
    const port = Number(settings.port);
    return {
      name: settings.name.trim().length < 2 || settings.name.trim().length > 80
        ? t('The project name must contain between 2 and 80 characters.', 'Der Projektname muss zwischen 2 und 80 Zeichen lang sein.')
        : undefined,
      repositoryUrl: project?.sourceType === 'git' && !project.github ? repositoryUrlError(settings.repositoryUrl.trim()) : undefined,
      repositoryBranch: project?.sourceType === 'git' && !project.github && (!settings.repositoryBranch.trim() || settings.repositoryBranch.trim().length > 160)
        ? t('The branch must contain between 1 and 160 characters.', 'Der Branch muss zwischen 1 und 160 Zeichen lang sein.')
        : undefined,
      rootDirectory: !isRelativeProjectPath(settings.rootDirectory.trim())
        ? t("Use a relative path without '..'.", "Verwende einen relativen Pfad ohne '..'.")
        : undefined,
      dockerfilePath: !isRelativeProjectPath(settings.dockerfilePath.trim())
        ? t("Use a relative path without '..'.", "Verwende einen relativen Pfad ohne '..'.")
        : undefined,
      port: !managedFileStorageRuntime && (!Number.isInteger(port) || port < 1 || port > 65_535)
        ? t('The port must be an integer between 1 and 65535.', 'Der Port muss eine ganze Zahl zwischen 1 und 65535 sein.')
        : undefined,
      healthcheckPath: !managedFileStorageRuntime && (!settings.healthcheckPath.trim().startsWith('/') || settings.healthcheckPath.trim().length > 200)
        ? t("The health-check path must begin with '/' and contain at most 200 characters.", "Der Healthcheck-Pfad muss mit '/' beginnen und höchstens 200 Zeichen lang sein.")
        : undefined,
      staticBasePath: settingsStaticBasePathError,
      memoryLimit: memoryLimitError(settings.memoryLimit, maximumMemory),
      cpuLimit: !/^\d+(?:\.\d+)?$/.test(settings.cpuLimit.trim()) || Number(settings.cpuLimit) < 0.1 || Number(settings.cpuLimit) > maximumCpu
        ? t('Use at least 0.1 vCPU and stay within the server capacity.', 'Verwende mindestens 0,1 vCPU und bleibe innerhalb der Serverkapazität.')
        : undefined,
    };
  }, [managedFileStorageRuntime, maximumMemory, maximumCpu, project?.github, project?.sourceType, settings, settingsStaticBasePathError, t]);
  const advancedError = settingsErrors.rootDirectory || settingsErrors.dockerfilePath || settingsErrors.port
    || settingsErrors.healthcheckPath || settingsErrors.staticBasePath || settingsErrors.memoryLimit || settingsErrors.cpuLimit;
  const settingsValid = Object.values(settingsErrors).every((error) => !error);
  const settingsDirty = project ? (
    settings.name !== project.name
    || (project.sourceType === 'git' && !project.github && settings.repositoryUrl !== (project.repositoryUrl ?? ''))
    || (project.sourceType === 'git' && !project.github && settings.repositoryBranch !== (project.branch ?? project.repositoryBranch ?? 'main'))
    || settings.rootDirectory !== (project.rootDirectory ?? '.')
    || settings.buildType !== (project.buildType ?? 'auto')
    || settings.dockerfilePath !== (project.dockerfilePath ?? 'Dockerfile')
    || (!managedFileStorageRuntime && settings.port !== String(project.port ?? 3000))
    || (!managedFileStorageRuntime && settings.healthcheckPath !== (project.healthcheckPath ?? '/'))
    || (settingsSupportsStaticBasePath ? settings.staticBasePath : null) !== (project.staticBasePath ?? null)
    || settings.memoryLimit !== (project.memoryLimit ?? '1g')
    || settings.cpuLimit !== (project.cpuLimit ?? '1.0')
  ) : false;

  useEffect(() => {
    if (!environmentDirty && !settingsDirty && !githubSettingsDirty && !previewSettingsDirty) return undefined;
    const preventNavigation = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', preventNavigation);
    return () => window.removeEventListener('beforeunload', preventNavigation);
  }, [environmentDirty, githubSettingsDirty, previewSettingsDirty, settingsDirty]);

  const checkedAvailability = (
    debouncedHostname === candidateHostname
    && debouncedZoneId === selectedZoneId
    && (availabilityQuery.data?.hostname === candidateHostname || availabilityQuery.data?.hostname === null)
  )
    ? availabilityQuery.data
    : undefined;
  const availabilityPending = Boolean(
    candidateHostname
    && (debouncedHostname !== candidateHostname || debouncedZoneId !== selectedZoneId || availabilityQuery.isFetching),
  );
  const canConnectDomain = Boolean(
    candidateHostname
    && checkedAvailability?.availability
    && checkedAvailability.zone?.id === selectedZoneId
    && !deletionFailed
    && !availabilityPending
    && !addDomain.isPending,
  );

  async function copyUrl() {
    if (!primaryUrl) return;
    try {
      await navigator.clipboard.writeText(primaryUrl);
      toast.success(t('URL copied', 'URL kopiert'), { description: primaryUrl.replace(/^https?:\/\//, '') });
    } catch {
      toast.error(t('URL could not be copied', 'URL konnte nicht kopiert werden'));
    }
  }

  function submitDomain(event: FormEvent) {
    event.preventDefault();
    const checkedHostname = availabilityQuery.data?.hostname;
    if (
      candidateHostname
      && checkedHostname === candidateHostname
      && checkedAvailability?.zone?.id === selectedZoneId
      && availabilityQuery.data?.availability
    ) addDomain.mutate({ hostname: candidateHostname, zoneId: selectedZoneId, replaceDomainId: domainToReplace?.id });
  }

  function updateSubdomain(value: string) {
    let nextValue = value.toLowerCase().replace(/^https?:\/\//, '').split('/')[0] ?? '';
    if (selectedZone) {
      const suffix = `.${selectedZone.name}`;
      if (nextValue.endsWith(suffix)) nextValue = nextValue.slice(0, -suffix.length);
    }
    if (addDomain.isError) addDomain.reset();
    setSubdomain(nextValue);
  }

  function requestEnvironmentRemoval(index: number) {
    const variable = environment[index];
    if (!variable) return;
    if (project?.environmentKeys?.includes(variable.key)) setEnvironmentRemovalIndex(index);
    else setEnvironment((current) => current.filter((_, itemIndex) => itemIndex !== index));
  }

  function beginDomainReplacement(domain: Domain) {
    const zone = [...zones]
      .sort((left, right) => right.name.length - left.name.length)
      .find((candidate) => domain.hostname === candidate.name || domain.hostname.endsWith(`.${candidate.name}`));
    setDomainToReplace(domain);
    setDomainFormOpen(true);
    addDomain.reset();
    if (zone) {
      setSelectedZoneId(zone.id);
      const replacingApex = domain.hostname === zone.name;
      setDomainMode(replacingApex ? 'apex' : 'subdomain');
      setSubdomain(replacingApex ? '' : domain.hostname.slice(0, -(zone.name.length + 1)));
    } else {
      setDomainMode('subdomain');
      setSubdomain('');
    }
  }

  if (projectQuery.isLoading) {
    return (
      <div className="grid gap-6" role="status" aria-label={t('Loading project details', 'Projektdetails werden geladen')}>
        <Skeleton className="h-8 w-32" />
        <Skeleton className="h-32" />
        <Skeleton className="h-12" />
        <Skeleton className="h-96" />
      </div>
    );
  }
  if (!project) {
    return (
      <div className="grid gap-6">
        <PageIntro
          eyebrow={<Link className="inline-flex items-center gap-1.5" to="/projects"><ArrowLeft className="size-3.5" />{t('Back to project list', 'Zur Projektliste')}</Link>}
          title={t('Project unavailable', 'Projekt nicht verfügbar')}
        />
        <ErrorState
          title={t('Could not load project', 'Projekt konnte nicht geladen werden')}
          message={projectQuery.error instanceof Error ? projectQuery.error.message : t('This project is unavailable.', 'Dieses Projekt ist nicht verfügbar.')}
          action={<Button onClick={() => projectQuery.refetch()}>{t('Try again', 'Erneut versuchen')}</Button>}
        />
      </div>
    );
  }

  const guide = {
    overview: fileStorage
      ? t('Check which files are online and upload a new version to replace them.', 'Prüfe, welche Dateien online sind. Eine neue Version ersetzt die bisherigen Dateien.')
      : t('Check which version is live, open the site or connect a database or AI model.', 'Sieh nach, welche Version online ist. Öffne die Website oder verbinde eine Datenbank oder ein KI-Modell.'),
    analytics: t('See how people find your website and which pages they visit.', 'Hier siehst du, wie Besucher deine Website finden und welche Seiten sie aufrufen.'),
    observability: fileStorage
      ? t('Check whether your files are reachable and review messages from the server.', 'Prüfe, ob deine Dateien erreichbar sind. Die Meldungen zeigen dir, was auf dem Server passiert.')
      : t('Check whether your app is running and look for the cause of an error in its messages.', 'Prüfe, ob deine App läuft. Ihre Meldungen helfen dir, die Ursache eines Fehlers zu finden.'),
    deployments: t('Compare versions, follow a publication or restore an earlier working version.', 'Vergleiche Versionen, verfolge eine Veröffentlichung oder hole eine frühere Version zurück.'),
    previews: t('Try changes from GitHub on a separate link before publishing them on your site.', 'Teste Änderungen aus GitHub über einen eigenen Link, bevor sie auf deiner Website erscheinen.'),
    domains: t('Choose the addresses people use to visit this project and who can open them.', 'Lege fest, unter welchen Webadressen dieses Projekt erreichbar ist und wer es öffnen darf.'),
    environment: fileStorage
      ? t('Save values for a future app. The files you publish here do not use them.', 'Speichere Werte für eine spätere App. Deine veröffentlichten Dateien verwenden diese Werte nicht.')
      : t('Give your app the settings it needs. Saved changes take effect with the next publication.', 'Hinterlege die Werte, die deine App braucht. Gespeicherte Änderungen gelten ab der nächsten Veröffentlichung.'),
    settings: t('Rename the project or change how Shelter prepares the next version.', 'Ändere den Projektnamen oder lege fest, wie Shelter die nächste Version vorbereitet.'),
  } satisfies Record<ProjectTab, string>;
  const tabHelp: Partial<Record<ProjectTab, string>> = {
    domains: help.domain,
    environment: help.variable,
    previews: t('A pull request proposes a code change on GitHub. A preview lets you open that version at a temporary address.', 'Ein Pull Request ist ein Änderungsvorschlag auf GitHub. Die Vorschau zeigt diese Version unter einer vorübergehenden Webadresse.'),
    analytics: t('A goal counts visits to a page you choose, for example a confirmation page after an order.', 'Ein Ziel zählt die Aufrufe einer bestimmten Seite, etwa der Bestätigung nach einer Bestellung.'),
    observability: fileStorage
      ? t('Messages come from the server that delivers your files. Look for an entry at the time the problem occurred.', 'Die Meldungen kommen von dem Server, der deine Dateien ausliefert. Suche nach Einträgen zu dem Zeitpunkt, an dem das Problem aufgetreten ist.')
      : t('Logs are messages from the running app. Check them around the time the issue started.', 'Protokolle sind Meldungen der laufenden App. Suche nach Einträgen zu dem Zeitpunkt, an dem das Problem aufgetreten ist.'),
    deployments: t('Each attempt gets its own entry. The production badge marks the active version.', 'Jeder Versuch hat einen eigenen Eintrag. „Öffentliche Version“ kennzeichnet die aktive Version.'),
  };
  const tabs: Array<{ id: ProjectTab; label: string; count?: number }> = [
    { id: 'overview', label: t('Overview', 'Übersicht') },
    ...(!fileStorage ? [{ id: 'analytics' as const, label: t('Web analytics', 'Webanalyse') }] : []),
    { id: 'observability', label: t('Health & logs', 'Status & Meldungen') },
    { id: 'deployments', label: fileStorage ? t('Versions', 'Versionen') : t('Deployments', 'Veröffentlichungen'), count: deployments.length },
    ...(!fileStorage && project.sourceType === 'git' ? [{ id: 'previews' as const, label: t('Previews', 'Vorschauen') }] : []),
    { id: 'domains', label: 'Domains', count: project.domains?.length ?? 0 },
    { id: 'environment', label: t('Variables', 'Variablen'), count: project.environmentKeys?.length ?? 0 },
    { id: 'settings', label: t('Settings', 'Einstellungen') },
  ];
  return (
    <div className="grid min-w-0 gap-6">
      <NavigationGuard
        when={environmentDirty || settingsDirty || githubSettingsDirty || previewSettingsDirty}
        title={t('Unsaved changes', 'Ungespeicherte Änderungen')}
        description={[environmentDirty, settingsDirty, githubSettingsDirty, previewSettingsDirty].filter(Boolean).length > 1
          ? t('Leaving now will discard your unsaved changes to this project.', 'Beim Verlassen gehen deine noch nicht gespeicherten Änderungen an diesem Projekt verloren.')
          : environmentDirty
            ? t('Leaving now will discard your unsaved environment variables.', 'Beim Verlassen gehen deine noch nicht gespeicherten Umgebungsvariablen verloren.')
            : githubSettingsDirty
              ? t('Leaving now will discard your changes to the GitHub branch or auto-deploy setting.', 'Beim Verlassen gehen deine Änderungen an GitHub-Branch oder Auto-Deploy verloren.')
              : previewSettingsDirty
                ? t('Leaving now will discard your unsaved preview settings.', 'Beim Verlassen gehen deine noch nicht gespeicherten Preview-Einstellungen verloren.')
              : t('Leaving now will discard your unsaved project configuration.', 'Beim Verlassen geht deine noch nicht gespeicherte Projektkonfiguration verloren.')}
      />

      <PageIntro
        mark={<ProjectMark id={project.id} className="size-11 rounded-2xl sm:size-13" />}
        eyebrow={<Link to="/projects" className="inline-flex items-center gap-1.5 hover:text-foreground"><ArrowLeft className="size-3.5" aria-hidden="true" />{t('All projects', 'Alle Projekte')}</Link>}
        title={project.name}
        besideTitle={
          <div className="inline-flex min-w-0 items-center sm:gap-2">
            {uncertain
              ? <StatusBadge status="error" label={t('Check website', 'Website prüfen')} />
              : <StatusBadge status={project.status} />}
            <ProjectPin project={project} />
          </div>
        }
        help={tabHelp[activeTab]}
        description={<>
          {guide[activeTab]}
          {project.sourceType === 'git' && !expert && (activeTab === 'overview' || activeTab === 'deployments') && (
            <span className="mt-1 block text-xs">
              {project.github?.autoDeploy
                ? t('Changes to {branch} publish automatically.', 'Änderungen an {branch} gehen automatisch online.', { branch: manualDeployBranch })
                : t('Publishing uses the latest files from {branch}.', 'Beim Veröffentlichen verwendet Shelter den letzten Stand von {branch}.', { branch: manualDeployBranch })}
            </span>
          )}
          {expert && (
            <span className="mt-1 block text-xs">
              {project.sourceType === 'git' ? (
                <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="truncate" title={project.github?.fullName ?? displayRepository(project.repositoryUrl)}>
                    {project.github?.fullName ?? displayRepository(project.repositoryUrl)}
                  </span>
                  <span className="inline-flex min-w-0 max-w-full items-center gap-1">
                    <GitBranch className="size-3.5 shrink-0" aria-hidden="true" />
                    <span className="sr-only">Branch </span>
                    <code className="truncate font-mono text-foreground" title={manualDeployBranch}>{manualDeployBranch}</code>
                  </span>
                  <span>{project.github
                    ? project.github.autoDeploy ? t('Auto-deploy on', 'Auto-Deploy an') : t('Auto-deploy off', 'Auto-Deploy aus')
                    : t('Manual only', 'Nur manuell')}</span>
                </span>
              ) : fileStorage
                ? t('Uploaded file storage · original paths are preserved', 'Hochgeladene Dateiablage · ursprüngliche Pfade bleiben erhalten')
                : t('Directly uploaded project', 'Direkt hochgeladenes Projekt')}
            </span>
          )}
        </>}
        actions={
          <>
            {primaryUrl && !deletionFailed && (
              <Button asChild variant="outline">
                <a href={primaryUrl} target="_blank" rel="noreferrer">{fileStorage ? t('Open storage', 'Ablage öffnen') : t('Visit', 'Öffnen')} <ExternalLink data-icon="inline-end" /></a>
              </Button>
            )}
            {project.sourceType === 'upload' ? (
              deletionFailed ? (
                <Button disabled><UploadCloud /> {t('Upload version', 'Version hochladen')}</Button>
              ) : (
                <Button asChild><Link to={`/projects/${project.id}/upload`}><UploadCloud /> {t('Upload version', 'Version hochladen')}</Link></Button>
              )
            ) : project.sourceType === 'git' ? (
              <Button
                onClick={() => deploy.mutate(undefined)}
                loading={deploy.isPending}
                disabled={deploymentActive || deletionFailed}
                aria-label={t('Deploy latest from branch {branch}', 'Veröffentlichen · Aktueller Stand von Branch {branch}', { branch: manualDeployBranch })}
                title={t(`Fetches the latest commit from “${manualDeployBranch}” and starts a deployment`, `Lädt den neuesten Commit von „${manualDeployBranch}“ und startet ein Deployment`)}
              >
                {!deploy.isPending && <Rocket />} {t('Deploy latest', 'Veröffentlichen')}
              </Button>
            ) : null}
          </>
        }
      />

      {projectQuery.isError && <ErrorState
        title={t('Project data could not be refreshed', 'Projektdaten konnten nicht aktualisiert werden')}
        message={t('Showing the last known state. Check for changes before saving.', 'Der letzte bekannte Stand wird angezeigt. Prüfe vor dem Speichern, ob sich etwas geändert hat.')}
        action={<Button variant="outline" loading={projectQuery.isFetching} onClick={() => void projectQuery.refetch()}>{t('Retry', 'Erneut versuchen')}</Button>}
      />}

      {project.sourceType === 'git' && deploy.isError && (
        <Alert variant="destructive">
          <AlertTriangle />
          <AlertTitle>{t(`Could not deploy “${manualDeployBranch}”`, `„${manualDeployBranch}“ konnte nicht veröffentlicht werden`)}</AlertTitle>
          <AlertDescription>{deploy.error instanceof Error ? deploy.error.message : t('Please try again.', 'Bitte versuche es erneut.')}</AlertDescription>
          <Button
            variant="outline"
            size="sm"
            className="col-start-2 mt-2 w-fit"
            onClick={() => deploy.mutate(undefined)}
            loading={deploy.isPending}
            disabled={deploymentActive || deletionFailed}
          >
            {!deploy.isPending && <Rocket />} {t('Try again', 'Erneut versuchen')}
          </Button>
        </Alert>
      )}

      {deletionFailed && (
        <Alert variant="destructive" className="p-4">
          <AlertTriangle />
          <AlertTitle>{t('The last deletion attempt was stopped safely.', 'Der letzte Löschversuch wurde sicher angehalten.')}</AlertTitle>
          <AlertDescription>
            {project.deletionError ?? t(
              'At least one project resource could not be cleaned up completely. The project remains disconnected from public routing.',
              'Mindestens eine Projektressource konnte nicht vollständig bereinigt werden. Das Projekt bleibt vom öffentlichen Routing getrennt.',
            )}
          </AlertDescription>
          <Button variant="outline" size="sm" className="col-start-2 mt-2 w-fit" onClick={() => setActiveTab('settings')}>
            {t('Retry cleanup', 'Cleanup erneut versuchen')}
          </Button>
        </Alert>
      )}

      <Tabs id="project-tabs" value={activeTab} onValueChange={(value) => setActiveTab(value as ProjectTab)} className="min-w-0 scroll-mt-20 gap-6">
        <SectionTabs label={t('Project sections', 'Projektbereiche')} items={tabs}
          selected={activeTab} onSelect={setActiveTab} />

        <TabsContent value="overview" className="grid min-w-0 gap-5">
          <motion.div className="grid min-w-0 gap-5" initial={{ opacity: 0, y: 5 }} animate={{ opacity: 1, y: 0 }}>
            {!deletionFailed && latestDeployment?.status === 'failed' ? (
              <Alert variant="destructive">
                <AlertTriangle />
                <AlertTitle>{t('The latest deployment failed', 'Die letzte Veröffentlichung ist fehlgeschlagen')}</AlertTitle>
                <AlertDescription>{uncertain
                  ? t('We could not confirm which version is online. Check your website now.', 'Wir konnten nicht bestätigen, welche Version erreichbar ist. Prüfe jetzt deine Website.')
                  : t('Check the cause and the publication log before trying again.', 'Prüfe vor einem neuen Versuch die Ursache und das Protokoll.')}</AlertDescription>
                <Button asChild variant="outline" size="sm" className="col-start-2 mt-2 w-fit">
                  <Link to={`/projects/${project.id}/deployments/${latestDeployment.id}`}>{t('Open errors and logs', 'Fehler und Logs öffnen')}</Link>
                </Button>
              </Alert>
            ) : !deletionFailed && latestDeployment && activeDeploymentStates.has(latestDeployment.status) ? (
              <Alert role="status">
                <LoaderCircle className="animate-spin" />
                <AlertTitle>{t('Deployment in progress', 'Veröffentlichung läuft')}</AlertTitle>
                <AlertDescription>{project.activeDeploymentId
                  ? t('The current production version stays online until the new build is ready.', 'Die aktuelle Produktionsversion bleibt online, bis der neue Build bereit ist.')
                  : t('Your first version goes live after it passes the health check.', 'Die erste Version geht online, sobald die App auf den Testaufruf antwortet.')}</AlertDescription>
                <Button asChild variant="outline" size="sm" className="col-start-2 mt-2 w-fit">
                  <Link to={`/projects/${project.id}/deployments/${latestDeployment.id}`}>{t('Follow live output', 'Live-Ausgabe verfolgen')}</Link>
                </Button>
              </Alert>
            ) : !deletionFailed && !latestDeployment ? (
              <Alert>
                <Rocket />
                <AlertTitle>{t('Your first deployment is still missing', 'Dieses Projekt ist noch nicht veröffentlicht')}</AlertTitle>
                <AlertDescription>{t('Start a build before routing traffic to this project.', 'Veröffentliche zuerst eine Version. Danach kannst du eine Webadresse verbinden.')}</AlertDescription>
                {project.sourceType === 'upload' ? (
                  <Button asChild size="sm" className="col-start-2 mt-2 w-fit"><Link to={`/projects/${project.id}/upload`}>{t('Upload version', 'Version hochladen')}</Link></Button>
                ) : (
                  <Button size="sm" className="col-start-2 mt-2 w-fit" onClick={() => deploy.mutate(undefined)} loading={deploy.isPending} disabled={deploymentActive}>
                    {!deploy.isPending && <Rocket />} {t('Deploy latest', 'Veröffentlichen')}
                  </Button>
                )}
              </Alert>

            ) : null}

            <div className={cn('grid min-w-0 items-start gap-5', project.activeDeploymentId && !deletionFailed && !uncertain && 'lg:grid-cols-[minmax(0,1.7fr)_minmax(20rem,1fr)]')}>
              {project.activeDeploymentId && !deletionFailed && !uncertain && (
                <ProjectPreviewCard project={project} publicUrl={primaryUrl} />
              )}

              <aside className={cn('order-first grid min-w-0 gap-4 lg:order-last', (!project.activeDeploymentId || deletionFailed || uncertain) && 'xl:grid-cols-3')} aria-label={t('Production status and project information', 'Produktionsstatus und Projektinformationen')}>
                <Card className="gap-3">
                  <CardHeader className="flex items-center justify-between gap-2">
                    <CardTitle>{t('Production', 'Öffentliche Version')}</CardTitle>
                    <Button size="sm" variant="ghost" onClick={() => setActiveTab('domains')}>
                      {t('Domains', 'Domains')} <ChevronRight data-icon="inline-end" />
                    </Button>
                  </CardHeader>
                  <CardContent className="grid gap-3">
                    {deletionFailed ? (
                      <div className="flex items-start gap-2 text-sm text-muted-foreground">
                        <ShieldAlert className="mt-0.5 size-4 shrink-0 text-destructive" />
                        <p>{t('Public routing is paused until cleanup finishes.', 'Das öffentliche Routing pausiert bis zum Abschluss der Bereinigung.')}</p>
                      </div>
                    ) : primaryUrl ? (
                      <div className="flex min-w-0 items-center gap-2">
                        <Globe2 className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                        <a className="min-w-0 flex-1 truncate font-mono text-sm hover:underline" href={primaryUrl} title={primaryUrl} target="_blank" rel="noreferrer">
                          {primaryUrl.replace(/^https?:\/\//, '')}
                        </a>
                        <Button variant="ghost" size="icon-sm" aria-label={t('Copy public URL', 'Öffentliche URL kopieren')} title={t('Copy public URL', 'Öffentliche URL kopieren')} onClick={copyUrl}>
                          <Copy aria-hidden="true" />
                        </Button>
                      </div>
                    ) : project.domains?.length ? (
                      <p className="text-sm text-muted-foreground">{primaryDomain
                        ? t('The primary domain is inactive. Check its status in Domains.', 'Die Hauptdomain ist inaktiv. Prüfe ihren Status unter Domains.')
                        : t('No domain is active. Check the connection in Domains.', 'Keine Domain ist aktiv. Prüfe die Verbindung unter Domains.')}</p>
                    ) : (
                      <Button variant="outline" size="sm" className="w-fit" onClick={() => setActiveTab('domains')}><Plus data-icon="inline-start" /> {t('Connect domain', 'Domain verbinden')}</Button>
                    )}
                    {project.activeDeploymentId && !deletionFailed ? (
                      <div className="flex items-center justify-between gap-3 border-t pt-3 text-xs">
                        <span className="text-muted-foreground">{uncertain ? t('Last known version', 'Zuletzt bekannte Version') : t('Active deployment', 'Aktuelle Version')}</span>
                        <Link className={cn('inline-flex items-center gap-1 font-medium hover:underline', expert && 'font-mono')} to={`/projects/${project.id}/deployments/${project.activeDeploymentId}`}>
                          {expert ? project.activeDeploymentId.slice(0, 8) : t('View details', 'Details ansehen')} <ChevronRight className="size-3.5" aria-hidden="true" />
                        </Link>
                      </div>
                    ) : !deletionFailed && <p className="text-xs text-muted-foreground">{t('No active deployment', 'Noch keine Version online')}</p>}
                    {!fileStorage && !deletionFailed && <ProjectDatabase project={project}/>}
                    {!fileStorage && !deletionFailed && <ProjectModel app={project} models={models.data?.models ?? []} query={models}/>}

                  </CardContent>
                </Card>

                <Card className="gap-3">
                  <CardHeader className="flex flex-wrap items-center justify-between gap-2">
                    <CardTitle>{t('Latest deployment', 'Letzte Veröffentlichung')}</CardTitle>
                    <Button variant="ghost" size="sm" onClick={() => setActiveTab('deployments')}>{t('View all', 'Alle ansehen')} <ChevronRight data-icon="inline-end" /></Button>
                  </CardHeader>
                  <CardContent>
                    {latestDeployment ? (
                      <Link
                        to={`/projects/${project.id}/deployments/${latestDeployment.id}`}
                        className="group grid min-w-0 gap-2 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
                      >
                        <span className="flex flex-wrap items-center gap-2">
                          <StatusBadge status={latestDeployment.status} />
                          <span className="text-xs text-muted-foreground" title={formatDate(latestDeployment.createdAt ?? latestDeployment.startedAt, locale)}>
                            {formatRelative(latestDeployment.createdAt ?? latestDeployment.startedAt, locale)}
                          </span>
                        </span>
                        <span className="line-clamp-2 text-sm font-medium group-hover:underline [overflow-wrap:anywhere]">
                          {latestDeployment.commitMessage || deploymentSourceLabel(latestDeployment, project)}
                        </span>
                        {expert && <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                          <GitCommitHorizontal className="size-3.5 shrink-0" aria-hidden="true" />
                          <code>{(latestDeployment.commitSha || latestDeployment.id).slice(0, 8)}</code>
                          {latestDeployment.commitMessage && <span className="truncate">· {deploymentSourceLabel(latestDeployment, project)}</span>}
                          {latestDeployment.durationSeconds != null && <span className="ml-auto shrink-0 tabular-nums">{formatDuration(latestDeployment.durationSeconds)}</span>}
                        </span>}
                      </Link>
                    ) : (
                      <p className="text-sm text-muted-foreground">{t('No deployment yet', 'Noch keine Veröffentlichung')}</p>
                    )}
                  </CardContent>
                </Card>

                <Card className="gap-3">
                  <CardHeader className="flex items-center justify-between gap-2">
                    <CardTitle>{t('Configuration', 'Projektdaten')}</CardTitle>
                    <Button variant="ghost" size="sm" onClick={() => setActiveTab('settings')}>{t('Edit', 'Bearbeiten')} <ChevronRight data-icon="inline-end" /></Button>
                  </CardHeader>
                  <CardContent>
                    <dl className="grid grid-cols-1 gap-3 text-sm">
                      <div className="flex items-start justify-between gap-4"><dt className="text-muted-foreground">{t('Source', 'Quelle')}</dt><dd className="text-right font-medium">{project.sourceType === 'git' ? t('Git repository', 'Git-Repository') : fileStorage ? t('File upload', 'Datei-Upload') : t('Direct upload', 'Direkt-Upload')}</dd></div>
                    </dl>
                    <TechnicalDetails className="mt-2" title={t('Build settings', 'Start und Erreichbarkeit')}>
                      <dl className="grid gap-3 text-sm">
                        {project.sourceType === 'git' && <div className="flex items-start justify-between gap-4"><dt className="text-muted-foreground">Branch</dt><dd title={manualDeployBranch} className="min-w-0 truncate text-right font-mono">{manualDeployBranch}</dd></div>}
                        <div className="flex items-start justify-between gap-4"><dt className="text-muted-foreground">Build</dt><dd className="text-right font-medium [overflow-wrap:anywhere]">{displayBuildType(project)}</dd></div>
                        {supportsStaticBasePath && <div className="flex items-start justify-between gap-4"><dt className="text-muted-foreground">{t('Hosting path', 'Hosting-Pfad')}</dt><dd className="min-w-0 truncate text-right font-mono" title={project.staticBasePath ?? undefined}>{project.staticBasePath ?? t('Automatic', 'Automatisch')}</dd></div>}
                      </dl>
                    </TechnicalDetails>
                  </CardContent>
                </Card>
              </aside>
            </div>
          </motion.div>
        </TabsContent>

        {!fileStorage && (
          <TabsContent value="analytics">
            <ProjectAnalyticsTab key={project.id} project={project} onOpenDomains={() => setActiveTab('domains')} />
          </TabsContent>
        )}

        <TabsContent value="observability" className="grid min-w-0 gap-5">
          <motion.section initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.2 }} className="grid min-w-0 gap-5">
            <h2 className="sr-only">{t('Project observability', 'Projektüberwachung')}</h2>
            <ProjectObservabilityTab project={project} onOpenSettings={() => setActiveTab('settings')} />
          </motion.section>
        </TabsContent>

        <TabsContent value="deployments" className="grid min-w-0 gap-5">
          <motion.section className="grid min-w-0 gap-5" initial={{ opacity: 0, y: 5 }} animate={{ opacity: 1, y: 0 }}>
            {project.sourceType === 'upload' && deploy.isError && (
              <Alert variant="destructive">
                <AlertTriangle />
                <AlertTitle>{fileStorage
                  ? t('Version could not be published', 'Version konnte nicht veröffentlicht werden')
                  : t('Deployment could not be started', 'Die Veröffentlichung konnte nicht gestartet werden')}</AlertTitle>
                <AlertDescription>{deploy.error instanceof Error ? deploy.error.message : t('Please try again.', 'Bitte versuche es erneut.')}</AlertDescription>
              </Alert>
            )}

            <Card className="min-w-0">
              <CardHeader className="border-b">
                <CardTitle>{fileStorage ? t('Version history', 'Versionsverlauf') : t('Deployment history', 'Bisherige Veröffentlichungen')}</CardTitle>
                <CardDescription>
                  {fileStorage
                    ? deployments.length === 50
                      ? t('The latest 50 versions of this file storage', 'Die neuesten 50 Versionen dieser Dateiablage')
                      : deployments.length === 1
                        ? t('1 version of this file storage', '1 Version dieser Dateiablage')
                        : t('{count} versions of this file storage', '{count} Versionen dieser Dateiablage', { count: deployments.length })
                    : deployments.length === 50
                      ? t('The latest 50 builds for this project', 'Die neuesten 50 Builds für dieses Projekt')
                      : t(
                        `${deployments.length} ${deployments.length === 1 ? 'build' : 'builds'} for this project`,
                        `${deployments.length} ${deployments.length === 1 ? 'Build' : 'Builds'} für dieses Projekt`,
                      )}
                </CardDescription>
                {project.sourceType === 'upload' && (
                  <CardAction>
                    <Button variant="outline" size="sm" onClick={() => deploy.mutate(undefined)} loading={deploy.isPending} disabled={deploymentActive || deletionFailed}>
                      {fileStorage ? t('Republish current files', 'Aktuelle Dateien neu veröffentlichen') : t('Redeploy current source', 'Aktuelle Quelle neu deployen')}
                    </Button>
                  </CardAction>
                )}
              </CardHeader>
              <CardContent className="p-2">
                {deployments.length > 0 ? (
                  <ol className="grid divide-y">
                    {deployments.map((deployment) => (
                      <li key={deployment.id}>
                        <Link
                          to={`/projects/${project.id}/deployments/${deployment.id}`}
                          className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-lg px-3 py-3.5 outline-none transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 sm:grid-cols-[minmax(0,1fr)_auto_auto]"
                        >
                          <span className="min-w-0">
                            <span className="mb-2 flex flex-wrap items-center gap-2">
                              <StatusBadge status={deployment.status} />
                              {project.activeDeploymentId === deployment.id && <Badge variant="secondary">{t('Production', 'Öffentliche Version')}</Badge>}
                              {deployment.trigger === 'github_push' && <Badge variant="outline">GitHub Push</Badge>}
                              {deployment.failureKind === 'timeout' && <Badge variant="outline">Timeout</Badge>}
                              {deployment.rollbackStatus === 'automatic_succeeded' && (
                                <Badge variant="outline" className="border-success/30 text-success">{t('Auto-recovered', 'Auto-Wiederherstellung')}</Badge>
                              )}
                              {deployment.rollbackStatus === 'automatic_failed' && (
                                <Badge variant="outline" className="border-destructive/30 text-destructive">{t('Recovery failed', 'Wiederherstellung fehlgeschlagen')}</Badge>
                              )}
                            </span>
                            <strong className="block truncate text-sm font-medium">{deployment.commitMessage || deploymentSourceLabel(deployment, project)}</strong>
                            {deployment.commitMessage && <small className="mt-1 block truncate text-xs text-muted-foreground">{deploymentSourceLabel(deployment, project)}</small>}
                            <small className="mt-1 block truncate font-mono text-xs text-muted-foreground">{deployment.commitSha?.slice(0, 8) ?? deployment.id.slice(0, 8)}{deployment.commitAuthor ? ` · ${deployment.commitAuthor}` : ''} · {formatRelative(deployment.createdAt ?? deployment.startedAt, locale)}</small>
                            {deployment.status === 'failed' && deployment.error && <small className="mt-1 block truncate text-xs text-destructive">{deployment.error}</small>}
                          </span>
                          <span className="hidden text-right text-xs text-muted-foreground sm:block">
                            <span className="block">{formatDate(deployment.startedAt ?? deployment.createdAt, locale)}</span>
                            <span className="mt-1 flex items-center justify-end gap-1"><Clock3 className="size-3.5" /> {formatDuration(deployment.durationSeconds)}</span>
                          </span>
                          <ChevronRight className="size-4 text-muted-foreground" />
                        </Link>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <Empty className="min-h-64">
                    <EmptyMedia variant="icon"><Rocket /></EmptyMedia>
                    <EmptyHeader>
                      <EmptyTitle>{fileStorage ? t('No versions yet', 'Noch keine Versionen') : t('No deployments yet', 'Noch keine Veröffentlichungen')}</EmptyTitle>
                      <EmptyDescription>{fileStorage
                        ? t('Upload the first version of this file storage.', 'Lade die erste Version dieser Dateiablage hoch.')
                        : project.sourceType === 'git'
                          ? t(`Deploy the latest state of “${manualDeployBranch}”.`, `Deploye den aktuellen Stand von „${manualDeployBranch}“.`)
                          : t('Start the first build for this project.', 'Starte den ersten Build für dieses Projekt.')}</EmptyDescription>
                    </EmptyHeader>
                    <EmptyContent>
                      {project.sourceType === 'upload' ? (
                        <Button asChild><Link to={`/projects/${project.id}/upload`}>{t('Upload version', 'Version hochladen')}</Link></Button>
                      ) : project.sourceType === 'git' ? (
                        <Button onClick={() => deploy.mutate(undefined)} loading={deploy.isPending} disabled={deploymentActive || deletionFailed}>
                          {!deploy.isPending && <Rocket />} {t('Deploy latest', 'Veröffentlichen')}
                        </Button>
                      ) : null}
                    </EmptyContent>
                  </Empty>
                )}
              </CardContent>
            </Card>
          </motion.section>
        </TabsContent>

        {!fileStorage && project.sourceType === 'git' && (
          <TabsContent value="previews" forceMount className="grid min-w-0 gap-5 data-[state=inactive]:hidden">
            <motion.section className="grid min-w-0 gap-5" initial={{ opacity: 0, y: 5 }} animate={{ opacity: 1, y: 0 }}>
              <ProjectPullRequestPreviews
                key={project.id}
                project={project}
                active={activeTab === 'previews'}
                highlightedPreviewId={searchParams.get('preview')}
                onDirtyChange={setPreviewSettingsDirty}
                onProjectChanged={invalidateProject}
              />
            </motion.section>
          </TabsContent>
        )}

        <TabsContent value="domains">
          <motion.section className="grid gap-5" initial={{ opacity: 0, y: 5 }} animate={{ opacity: 1, y: 0 }}>
            <ExternalCustomerDomains
              projectId={project.id}
              projectName={project.name}
              projectDomains={project.domains ?? []}
              disabled={deletionFailed}
              onRemove={domain => { removeDomain.reset(); setDomainToRemove(domain); }}
              onEditManaged={beginDomainReplacement}
              onAddManaged={() => {
                addDomain.reset(); setDomainToReplace(undefined); setDomainMode('subdomain');
                setSubdomain(''); setDomainFormOpen(true);
              }}
            />
            <Dialog open={domainFormOpen} onOpenChange={open => { if (!addDomain.isPending) setDomainFormOpen(open); }}>
              <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-2xl">
                <DialogHeader>
                  <DialogTitle>{domainToReplace ? t('Replace Cloudflare domain', 'Cloudflare-Domain ersetzen') : t('Connect a Cloudflare domain', 'Cloudflare-Domain verbinden')}</DialogTitle>
                  <DialogDescription>{domainToReplace
                    ? t(`The new domain is activated before ${domainToReplace.hostname} is removed.`, `Die neue Domain wird aktiviert, bevor ${domainToReplace.hostname} entfernt wird.`)
                    : t('Choose a domain from the connected account. Shelter creates its DNS record.', 'Wähle eine Domain aus dem verbundenen Konto. Shelter erstellt den DNS-Eintrag.')}</DialogDescription>
                </DialogHeader>
                  <form className="grid gap-5" onSubmit={submitDomain}>
                    <div className="grid gap-2">
                      <div className="flex items-center gap-1"><Label>{t('Domain type', 'Domain-Typ')}</Label><Help topic={t('Domain type', 'Domain-Typ')} text={help.domain} /></div>
                      <RadioGroup
                        className="grid gap-3 sm:grid-cols-2"
                        value={domainMode}
                        onValueChange={(value) => {
                          if (addDomain.isError) addDomain.reset();
                          setDomainMode(value as DomainMode);
                        }}
                        disabled={addDomain.isPending}
                        aria-label={t('Domain type', 'Domain-Typ')}
                      >
                        <Label
                          htmlFor="domain-mode-apex"
                          className={`flex cursor-pointer items-start gap-3 rounded-lg border p-4 transition-colors hover:bg-accent/50 ${domainMode === 'apex' ? 'border-primary bg-accent/60' : ''}`}
                        >
                          <RadioGroupItem id="domain-mode-apex" value="apex" className="mt-0.5" />
                          <span className="grid gap-1">
                            <strong className="text-sm font-medium">{t('Apex domain', 'Stammdomain')}</strong>
                            <span className="text-xs font-normal leading-relaxed text-muted-foreground">{t(`Use ${selectedZone?.name ?? 'domain.tld'} directly`, `Direkt ${selectedZone?.name ?? 'domain.tld'} verwenden`)}</span>
                          </span>
                        </Label>
                        <Label
                          htmlFor="domain-mode-subdomain"
                          className={`flex cursor-pointer items-start gap-3 rounded-lg border p-4 transition-colors hover:bg-accent/50 ${domainMode === 'subdomain' ? 'border-primary bg-accent/60' : ''}`}
                        >
                          <RadioGroupItem id="domain-mode-subdomain" value="subdomain" className="mt-0.5" />
                          <span className="grid gap-1">
                            <strong className="text-sm font-medium">Subdomain</strong>
                            <span className="text-xs font-normal leading-relaxed text-muted-foreground">{t(`For example app.${selectedZone?.name ?? 'domain.tld'}`, `Zum Beispiel app.${selectedZone?.name ?? 'domain.tld'}`)}</span>
                          </span>
                        </Label>
                      </RadioGroup>
                    </div>

                    <div className={domainMode === 'subdomain' ? 'grid items-start gap-3 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]' : 'grid items-start gap-3'}>
                      {domainMode === 'subdomain' && (
                        <>
                          <Field
                            label="Subdomain"
                            id="subdomain"
                            name="subdomain"
                            value={subdomain}
                            onChange={(event) => updateSubdomain(event.target.value)}
                            placeholder="app"
                            autoCapitalize="none"
                            autoCorrect="off"
                            spellCheck={false}
                            disabled={addDomain.isPending}
                            hint={t('Nested names are supported, e.g. preview.shop', 'Für shop.beispiel.de reicht hier shop.')}
                            error={subdomain && !subdomainValid ? t('Use letters, numbers, hyphens, and dots.', 'Nutze Buchstaben, Zahlen, Bindestriche und Punkte.') : undefined}
                          />
                          <span className="hidden pt-8 text-lg text-muted-foreground md:block" aria-hidden="true">.</span>
                        </>
                      )}
                      <SelectField
                        label={t('Cloudflare domain', 'Cloudflare-Domain')}
                        id="cloudflare-zone"
                        name="cloudflare-zone"
                        value={selectedZoneId}
                        onChange={(event) => {
                          if (addDomain.isError) addDomain.reset();
                          setSelectedZoneId(event.target.value);
                        }}
                        disabled={zonesQuery.isLoading || zones.length === 0 || addDomain.isPending}
                        hint={t('Directly from your connected account', 'Direkt aus deinem verbundenen Account')}
                      >
                        {zonesQuery.isLoading && <option value="">{t('Loading domains…', 'Domains werden geladen …')}</option>}
                        {!zonesQuery.isLoading && zones.length === 0 && <option value="">{t('No active domain', 'Keine aktive Domain')}</option>}
                        {zones.map((zone) => <option value={zone.id} key={zone.id}>{zone.name}</option>)}
                      </SelectField>
                    </div>

                    <div className="border-t pt-4">
                      <span className="block text-sm text-muted-foreground">{t('Full hostname', 'Vollständiger Hostname')}</span>
                      <code className="mt-1 block break-all text-sm font-medium">
                        {candidateHostname || (domainMode === 'apex' ? selectedZone?.name ?? 'domain.tld' : `subdomain.${selectedZone?.name ?? 'domain.tld'}`)}
                      </code>
                    </div>

                    <div aria-live="polite" aria-atomic="true">
                      {addDomain.isError ? (
                        <Alert variant="destructive"><AlertTriangle /><AlertTitle>{t('Domain could not be connected', 'Domain konnte nicht verbunden werden')}</AlertTitle><AlertDescription>{addDomain.error instanceof Error ? addDomain.error.message : t('Please try again.', 'Bitte versuche es erneut.')}</AlertDescription></Alert>
                      ) : zonesQuery.isLoading ? (
                        <Alert role="status"><LoaderCircle className="animate-spin" /><AlertTitle>{t('Loading Cloudflare domains', 'Cloudflare-Domains werden geladen')}</AlertTitle><AlertDescription>{t('Fetching active zones.', 'Aktive Zonen werden abgefragt.')}</AlertDescription></Alert>
                      ) : zonesQuery.isError ? (
                        <Alert variant="destructive"><AlertTriangle /><AlertTitle>{t('Domains could not be loaded', 'Domains konnten nicht geladen werden')}</AlertTitle><AlertDescription>{zonesQuery.error instanceof Error ? zonesQuery.error.message : t('Check the Cloudflare connection.', 'Prüfe die Cloudflare-Verbindung.')}</AlertDescription><Button type="button" variant="outline" size="sm" className="col-start-2 mt-2 w-fit" onClick={() => zonesQuery.refetch()}>{t('Try again', 'Erneut versuchen')}</Button></Alert>
                      ) : zones.length === 0 ? (
                        <Alert><AlertTriangle /><AlertTitle>{t('No active Cloudflare domain found', 'Keine aktive Cloudflare-Domain gefunden')}</AlertTitle><AlertDescription>{t('Connect an account with at least one active zone.', 'Verbinde einen Account mit mindestens einer aktiven Zone.')}</AlertDescription><Button asChild variant="outline" size="sm" className="col-start-2 mt-2 w-fit"><Link to="/settings/cloudflare">{t('Go to settings', 'Zu Einstellungen')}</Link></Button></Alert>
                      ) : domainMode === 'subdomain' && subdomain && !subdomainValid ? (
                        <Alert variant="destructive"><AlertTriangle /><AlertTitle>{t('Subdomain is invalid', 'Subdomain ist ungültig')}</AlertTitle><AlertDescription>{t('Do not begin or end with a hyphen.', 'Nicht mit einem Bindestrich beginnen oder enden.')}</AlertDescription></Alert>
                      ) : availabilityPending ? (
                        <Alert role="status"><LoaderCircle className="animate-spin" /><AlertTitle>{t('Checking availability', 'Verfügbarkeit wird geprüft')}</AlertTitle><AlertDescription>{candidateHostname}</AlertDescription></Alert>
                      ) : availabilityQuery.isError && debouncedHostname === candidateHostname ? (
                        <Alert variant="destructive"><AlertTriangle /><AlertTitle>{t('Check failed', 'Prüfung fehlgeschlagen')}</AlertTitle><AlertDescription>{availabilityQuery.error instanceof Error ? availabilityQuery.error.message : t('Cloudflare is currently unavailable.', 'Cloudflare ist gerade nicht erreichbar.')}</AlertDescription></Alert>
                      ) : checkedAvailability?.availability ? (
                        <Alert role="status" className="border-success/25 bg-success/8 text-foreground"><CheckCircle2 className="text-success" /><AlertTitle>{t('Hostname is available', 'Hostname ist verfügbar')}</AlertTitle><AlertDescription>{availabilityMessage(checkedAvailability.reason, checkedAvailability.message)}</AlertDescription></Alert>
                      ) : checkedAvailability ? (
                        <Alert variant="destructive"><AlertTriangle /><AlertTitle>{unavailabilityTitle(checkedAvailability.reason)}</AlertTitle><AlertDescription>{availabilityMessage(checkedAvailability.reason, checkedAvailability.message)}</AlertDescription></Alert>
                      ) : (
                        <Alert role="status"><Cloud /><AlertTitle>{t('Ready to check', 'Bereit zur Prüfung')}</AlertTitle><AlertDescription>{domainMode === 'apex'
                          ? t('Select a Cloudflare domain; Shelter checks the apex domain live.', 'Wähle eine Cloudflare-Domain; Shelter prüft die Hauptdomain live.')
                          : t('Enter a subdomain; Shelter checks it live in Cloudflare.', 'Gib eine Subdomain ein; Shelter prüft sie live in Cloudflare.')}</AlertDescription></Alert>
                      )}
                    </div>

                    <div className="flex flex-col-reverse items-stretch justify-between gap-3 border-t pt-4 sm:flex-row sm:items-center">
                      <span className="text-xs text-muted-foreground">{t('DNS is created only when you connect the domain.', 'DNS wird erst beim Verbinden angelegt.')}</span>
                      <Button type="submit" loading={addDomain.isPending} disabled={!canConnectDomain}>
                        {domainToReplace ? <Pencil /> : <Plus />} {domainToReplace ? t('Replace domain safely', 'Domain sicher ersetzen') : t('Connect domain', 'Domain verbinden')}
                      </Button>
                    </div>
                  </form>
              </DialogContent>
            </Dialog>
          </motion.section>
        </TabsContent>

        <TabsContent value="environment">
          <motion.section className="grid gap-5" initial={{ opacity: 0, y: 5 }} animate={{ opacity: 1, y: 0 }}>
            {fileStorage && (
              <Alert role="note">
                <KeyRound />
                <AlertTitle>{t('File storage does not receive environment variables', 'Dateiablagen erhalten keine Umgebungsvariablen')}</AlertTitle>
                <AlertDescription>{t(
                  'If you later switch to Node.js or a Dockerfile, your app can use the saved values. Uploading the files again keeps the values separate.',
                  'Wenn du später zu Node.js oder einem Dockerfile wechselst, kann deine App die Werte nutzen. Auch beim erneuten Hochladen bleiben sie von deinen Dateien getrennt.',
                )}</AlertDescription>
              </Alert>
            )}
            <Card>
              <CardHeader className="border-b">
                <CardTitle>{t('Environment variables', 'Umgebungsvariablen')}</CardTitle>
                <CardDescription>{t('Saved values stay private. Leave a value blank to keep it unchanged.', 'Gespeicherte Werte bleiben privat. Lass ein Wertefeld leer, um den bisherigen Wert zu behalten.')}</CardDescription>
                <CardAction><Badge variant="secondary"><KeyRound /> {t('Encrypted', 'Verschlüsselt')}</Badge></CardAction>
              </CardHeader>
              <CardContent className="grid gap-4">
                {environment.length > 0 ? environment.map((variable, index) => (
                  <div className="grid min-w-0 gap-3 border-b py-4 first:pt-0 last:border-b-0 sm:grid-cols-[minmax(10rem,0.8fr)_minmax(12rem,1.2fr)_auto] sm:items-start" key={`${index}-${project.environmentKeys?.[index] ?? 'new'}`}>
                    <div className="grid gap-2">
                      <Label htmlFor={`environment-key-${index}`} className="text-sm font-medium">Variable</Label>
                      <Input
                        id={`environment-key-${index}`}
                        aria-label={t(`Variable ${index + 1} name`, `Name Variable ${index + 1}`)}
                        aria-invalid={Boolean(environmentErrors[index]) || undefined}
                        aria-describedby={environmentErrors[index] ? `environment-error-${index}` : undefined}
                        value={variable.key}
                        onChange={(event) => setEnvironment((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, key: event.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '') } : item))}
                        placeholder="API_KEY"
                        className="font-mono"
                        disabled={saveEnvironment.isPending}
                        maxLength={MAX_ENVIRONMENT_KEY_LENGTH}
                      />
                    </div>
                    <div className="grid gap-2">
                      <Label htmlFor={`environment-value-${index}`} className="text-sm font-medium">{t('New value', 'Neuer Wert')}</Label>
                      <Input
                        id={`environment-value-${index}`}
                        aria-label={t(`Variable ${index + 1} value`, `Wert Variable ${index + 1}`)}
                        aria-invalid={Boolean(environmentErrors[index]) || undefined}
                        aria-describedby={environmentErrors[index] ? `environment-error-${index}` : undefined}
                        type="password"
                        autoComplete="new-password"
                        value={variable.value ?? ''}
                        onChange={(event) => setEnvironment((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, value: event.target.value } : item))}
                        placeholder={project.environmentKeys?.includes(variable.key) ? t('••••••••  unchanged', '••••••••  unverändert') : t('Enter secret', 'Secret eingeben')}
                        className="font-mono"
                        disabled={saveEnvironment.isPending}
                        maxLength={MAX_ENVIRONMENT_VALUE_LENGTH}
                      />
                      {environmentErrors[index] && <p className="text-xs text-destructive" id={`environment-error-${index}`} role="alert">{environmentErrors[index]}</p>}
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-10 w-full text-muted-foreground hover:text-destructive sm:mt-6 sm:size-8 sm:px-0"
                      type="button"
                      onClick={() => requestEnvironmentRemoval(index)}
                      disabled={saveEnvironment.isPending}
                      aria-label={t(`Remove ${variable.key || 'variable'}`, `${variable.key || 'Variable'} entfernen`)}
                    >
                      <X /> <span className="sm:sr-only">{t('Remove variable', 'Variable entfernen')}</span>
                    </Button>
                  </div>
                )) : (
                  <Empty className="min-h-44">
                    <EmptyMedia variant="icon"><KeyRound /></EmptyMedia>
                    <EmptyHeader><EmptyTitle>{t('No variables yet', 'Noch keine Variablen')}</EmptyTitle><EmptyDescription>{t('Only add values your application needs at runtime.', 'Füge nur Werte hinzu, die deine Anwendung zur Laufzeit benötigt.')}</EmptyDescription></EmptyHeader>
                  </Empty>
                )}

                <div className="flex flex-wrap gap-2">
                  <Button variant="outline" className="w-fit" type="button" onClick={() => setEnvironment((current) => [...current, { key: '', value: '' }])} disabled={saveEnvironment.isPending || environment.length >= MAX_ENVIRONMENT_VARIABLES}><Plus /> {t('Add variable', 'Variable hinzufügen')}</Button>
                  <EnvironmentImportDialog
                    existingKeys={environment.map((variable) => variable.key)}
                    disabled={saveEnvironment.isPending}
                    allowEmptyValues={false}
                    onImport={(variables) => setEnvironment((current) => mergeEnvironmentVariables(current, variables))}
                  />
                </div>

                {!environmentValid && environment.length > 0 && (
                  <Alert variant="destructive"><AlertTriangle /><AlertTitle>{t('Check the highlighted variables', 'Bitte prüfe die markierten Variablen')}</AlertTitle><AlertDescription>{environmentGlobalError ?? t('Use each name only once. Enter a value for every new variable.', 'Verwende jeden Namen nur einmal. Gib für jede neue Variable einen Wert ein.')}</AlertDescription></Alert>
                )}
                {saveEnvironment.isError && (
                  <Alert variant="destructive"><AlertTriangle /><AlertTitle>{t('Environment could not be saved', 'Umgebung konnte nicht gespeichert werden')}</AlertTitle><AlertDescription>{saveEnvironment.error instanceof Error ? saveEnvironment.error.message : t('Please try again.', 'Bitte versuche es erneut.')}</AlertDescription></Alert>
                )}
              </CardContent>
              <CardFooter className="flex flex-col items-stretch justify-between gap-3 sm:flex-row sm:items-center">
                <span className="text-xs text-muted-foreground">{fileStorage
                  ? t('Saving leaves your files unchanged.', 'Deine Dateien bleiben beim Speichern unverändert.')
                  : t('Changes apply to the next deployment.', 'Änderungen gelten ab der nächsten Veröffentlichung.')}</span>
                <Button onClick={() => saveEnvironment.mutate()} loading={saveEnvironment.isPending} disabled={!environmentValid || !environmentDirty || deletionFailed}>{t('Save changes', 'Änderungen speichern')}</Button>
              </CardFooter>
            </Card>
            {!fileStorage && <Card><CardContent><SupabaseConnections project={{ id: project.id, name: project.name }} /></CardContent></Card>}
          </motion.section>
        </TabsContent>

        <TabsContent value="settings" forceMount={githubSettingsDirty || undefined} className="data-[state=inactive]:hidden">
          <motion.section className="grid gap-5" initial={{ opacity: 0, y: 5 }} animate={{ opacity: 1, y: 0 }}>
            <h2 className="sr-only">{t('Project settings', 'Projekteinstellungen')}</h2>

            {project.sourceType === 'git' && (
              <ProjectGitHubConnection
                key={project.id}
                project={project}
                disabled={project.status === 'deploying' || deletionFailed}
                onUpdated={(updated) => {
                  queryClient.setQueryData(['project', id], updated);
                  settingsInitialized.current = updated.id;
                  setSettings(projectSettingsDraft(updated));
                  invalidateProject();
                }}
                onDirtyChange={setGithubSettingsDirty}
              />
            )}

            <form className="grid gap-5" onSubmit={(event) => { event.preventDefault(); if (settingsValid && settingsDirty) saveSettings.mutate(); }}>
              <Card>
                <CardHeader className="border-b">
                  <CardTitle>{t('Project settings', 'Projekteinstellungen')}</CardTitle>
                  <CardDescription>{t('Changes take effect on the next deployment.', 'Änderungen werden bei der nächsten Veröffentlichung übernommen.')}</CardDescription>
                </CardHeader>
                <CardContent className="grid gap-5 sm:grid-cols-2">
                  <Field
                    id="project-settings-name"
                    label={t('Project name', 'Projektname')}
                    value={settings.name}
                    onChange={(event) => setSettings((current) => ({ ...current, name: event.target.value }))}
                    error={settingsErrors.name}
                    maxLength={80}
                    disabled={saveSettings.isPending || deletionFailed}
                  />
                  {project.sourceType === 'git' && !project.github && (
                    <Field
                      id="project-settings-branch"
                      label={t('Git branch', 'Git-Branch')}
                      help={help.branch}
                      value={settings.repositoryBranch}
                      onChange={(event) => setSettings((current) => ({ ...current, repositoryBranch: event.target.value }))}
                      error={settingsErrors.repositoryBranch}
                      maxLength={160}
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      disabled={saveSettings.isPending || project.status === 'deploying' || deletionFailed}
                    />
                  )}
                  {project.sourceType === 'git' && !project.github && (
                    <Field
                      id="project-settings-repository"
                      label={t('Repository URL', 'Repository-URL')}
                      help={help.repository}
                      type="url"
                      value={settings.repositoryUrl}
                      onChange={(event) => setSettings((current) => ({ ...current, repositoryUrl: event.target.value }))}
                      error={settingsErrors.repositoryUrl}
                      hint={t('Public HTTPS repository without credentials in the URL', 'Öffentliches HTTPS-Repository ohne Zugangsdaten in der URL')}
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      disabled={saveSettings.isPending || project.status === 'deploying' || deletionFailed}
                      className="sm:col-span-2"
                    />
                  )}
                  {project.github && (
                    <div className="grid gap-2 sm:col-span-2">
                      <Label>{t('Repository source', 'Repository-Quelle')}</Label>
                      <div className="flex min-w-0 items-center justify-between gap-3 rounded-lg border bg-muted/20 p-4">
                        <div className="min-w-0">
                          <strong className="block truncate text-sm font-medium">{project.github.fullName}</strong>
                          <p className="mt-1 text-xs text-muted-foreground">{t('Repository and branch are managed in the GitHub section above.', 'Repository und Branch werden im GitHub-Bereich oberhalb verwaltet.')}</p>
                        </div>
                        <Badge variant="secondary" className="shrink-0">GitHub App</Badge>
                      </div>
                    </div>
                  )}
                </CardContent>
                <CardContent className="border-t pt-4">
                  <button type="button" className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-sm text-left focus-visible:outline-2 focus-visible:outline-ring"
                    aria-expanded={advancedSettings} aria-controls="advanced-project-settings"
                    onClick={() => setAdvancedSettings(!advancedSettings)}>
                    <span className="font-medium">{advancedSettings ? t('Hide advanced settings', 'Erweiterte Einstellungen ausblenden') : t('Advanced settings', 'Erweiterte Einstellungen')}</span>
                    <ChevronRight className={cn('size-4 shrink-0 text-muted-foreground', advancedSettings && 'rotate-90')} aria-hidden="true" />
                  </button>
                  <p className="mt-1 text-sm text-muted-foreground">{t('Build, routing and app limits', 'Start, Erreichbarkeit und Speicher der App')}</p>
                  {advancedError && !advancedSettings && <p role="alert" className="mt-2 text-sm text-destructive">
                    {t('Check advanced settings before saving.', 'Prüfe vor dem Speichern die erweiterten Einstellungen.')} {advancedError}
                  </p>}
                </CardContent>
                <div id="advanced-project-settings" hidden={!advancedSettings}>
                  {advancedSettings && <div className="grid gap-6">
                    <section className="grid gap-5 border-t pt-5">
                    <CardHeader>
                      <CardTitle>{t('Build and routing', 'Build und Routing')}</CardTitle>
                      <CardDescription>{t('Controls detection, build context, and health checks.', 'Steuert Erkennung, Build-Kontext und Healthcheck.')}</CardDescription>
                    </CardHeader>
                    <CardContent className="grid gap-5 sm:grid-cols-2">
                      <SelectField
                        id="project-settings-build-type"
                        label={t('Build type', 'Build-Typ')}
                        help={help.build}
                        value={settings.buildType}
                        onChange={(event) => {
                          const buildType = event.target.value as ProjectBuildType;
                          setSettings((current) => ({
                            ...current,
                            buildType,
                            staticBasePath: buildType === 'node' || buildType === 'dockerfile' ? null : current.staticBasePath,
                          }));
                        }}
                        disabled={saveSettings.isPending || project.status === 'deploying' || deletionFailed}
                      >
                        <option value="auto">{t('Detect automatically', 'Automatisch erkennen')}</option>
                        <option value="static">{t('Static website', 'Statische Website')}</option>
                        <option value="node">Node.js / Next.js</option>
                        <option value="dockerfile">Dockerfile</option>
                      </SelectField>
                      <Field
                        id="project-settings-root-directory"
                        label={t('Project directory', 'Projektverzeichnis')}
                        help={help.directory}
                        value={settings.rootDirectory}
                        onChange={(event) => setSettings((current) => ({ ...current, rootDirectory: event.target.value }))}
                        error={settingsErrors.rootDirectory}
                        hint={t('Relative to the repository or archive root, usually .', 'Relativ zum Repository- oder Archiv-Root, meist .')}
                        autoCapitalize="none"
                        autoCorrect="off"
                        spellCheck={false}
                        disabled={saveSettings.isPending || project.status === 'deploying' || deletionFailed}
                      />
                      {settings.buildType === 'dockerfile' && (
                        <Field
                          id="project-settings-dockerfile"
                          label={t('Dockerfile path', 'Dockerfile-Pfad')}
                          help={help.dockerfile}
                          value={settings.dockerfilePath}
                          onChange={(event) => setSettings((current) => ({ ...current, dockerfilePath: event.target.value }))}
                          error={settingsErrors.dockerfilePath}
                          autoCapitalize="none"
                          autoCorrect="off"
                          spellCheck={false}
                          disabled={saveSettings.isPending || project.status === 'deploying' || deletionFailed}
                        />
                      )}
                      {managedFileStorageRuntime ? (
                        <Alert role="note" className="sm:col-span-2">
                          <Box />
                          <AlertTitle>{t('Managed file runtime', 'Verwaltete Datei-Laufzeit')}</AlertTitle>
                          <AlertDescription>{t(
                            'Shelter serves this file storage through its fixed internal web runtime on port 8080 and checks /. Application port and health-check path cannot be changed for this runtime.',
                            'Shelter stellt diese Dateiablage über seine feste interne Web-Laufzeit auf Port 8080 bereit und prüft /. Anwendungs-Port und Healthcheck-Pfad sind für diese Laufzeit nicht änderbar.',
                          )}</AlertDescription>
                        </Alert>
                      ) : (
                        <>
                          <Field
                            id="project-settings-port"
                            label={t('Application port', 'Anwendungs-Port')}
                            help={help.port}
                            type="number"
                            min={1}
                            max={65_535}
                            step={1}
                            value={settings.port}
                            onChange={(event) => setSettings((current) => ({ ...current, port: event.target.value }))}
                            error={settingsErrors.port}
                            hint={t('Fallback for Node and Docker runtimes', 'Fallback für Node- und Docker-Laufzeiten')}
                            disabled={saveSettings.isPending || project.status === 'deploying' || deletionFailed}
                          />
                          <Field
                            id="project-settings-healthcheck"
                            label={t('Health check path', 'Healthcheck-Pfad')}
                            help={help.health}
                            value={settings.healthcheckPath}
                            onChange={(event) => setSettings((current) => ({ ...current, healthcheckPath: event.target.value }))}
                            error={settingsErrors.healthcheckPath}
                            placeholder="/"
                            autoCapitalize="none"
                            autoCorrect="off"
                            spellCheck={false}
                            disabled={saveSettings.isPending || project.status === 'deploying' || deletionFailed}
                          />
                        </>
                      )}
                      {settingsSupportsStaticBasePath && (
                        <StaticBasePathControl
                          id="settings-static-base-path"
                          value={settings.staticBasePath}
                          onChange={(staticBasePath) => setSettings((current) => ({ ...current, staticBasePath }))}
                          disabled={saveSettings.isPending || project.status === 'deploying' || deletionFailed}
                          className="sm:col-span-2"
                        />
                      )}
                    </CardContent>
                    </section>

                    <section className="grid gap-5 border-t pt-5">
                    <CardHeader>
                      <CardTitle>{t('App resources', 'App-Ressourcen')}</CardTitle>
                      <CardDescription>{t('Memory and CPU for the running app. Build memory is managed separately in Settings → Builds.', 'Arbeitsspeicher und CPU für die laufende App. Das Limit für die Veröffentlichung findest du unter Einstellungen → Speicher für Builds.')}</CardDescription>
                    </CardHeader>
                    <CardContent className="grid gap-5">
                      {capacity ? <>
                        <dl className="grid grid-cols-2 gap-4 rounded-xl bg-muted/30 p-4 sm:grid-cols-3">
                          {[
                            [t('Server RAM', 'Server-RAM'), memoryCopy(capacity.memory.totalBytes)],
                            [t('Project RAM budget', 'RAM-Spielraum für dieses Projekt'), memoryCopy(capacity.memory.maximumBytes)],
                            [t('Other project RAM limits', 'RAM-Limits anderer Projekte'), memoryCopy(capacity.memory.otherProjectLimitsBytes)],
                            [t('Server CPU', 'Server-CPU'), `${capacity.cpu.totalCores} vCPU`],
                            [t('Project CPU budget', 'CPU-Spielraum für dieses Projekt'), `${new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(capacity.cpu.maximumCores)} vCPU`],
                            [t('Other project CPU limits', 'CPU-Limits anderer Projekte'), `${new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(capacity.cpu.otherProjectLimitsCores)} vCPU`],
                          ].map(([label, value], index) => <div key={label} className={['order-1 sm:order-none', 'order-3 sm:order-none', 'order-5 sm:order-none', 'order-2 sm:order-none', 'order-4 sm:order-none', 'order-6 sm:order-none'][index]}><dt className="text-xs text-muted-foreground">{label}</dt><dd className="mt-1 font-mono text-base font-medium">{value}</dd></div>)}
                        </dl>
                        <p className="text-sm text-muted-foreground">{t('Currently available RAM: {free}. System headroom: {system}. CPU load: {cpu}%. Budgets account for other configured project limits; CPU time is shared and limits do not reserve resources.', 'Aktuell verfügbares RAM: {free}. Puffer für das System: {system}. CPU-Auslastung: {cpu}%. Der Spielraum berücksichtigt die konfigurierten Limits anderer Projekte; CPU-Zeit wird geteilt und Limits reservieren keine Ressourcen.', { free: memoryCopy(capacity.memory.availableBytes), system: memoryCopy(capacity.memory.systemHeadroomBytes), cpu: new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(capacity.cpu.usagePercent) })}</p>
                      </> : <p role="status" className="text-sm text-muted-foreground">{resourcesQuery.isPending
                        ? t('Reading server capacity …', 'Serverkapazität wird gelesen …')
                        : t('No recent server measurements are available. Existing limits remain editable; the project budget cannot be calculated yet.', 'Es liegen keine aktuellen Servermessungen vor. Bestehende Limits bleiben bearbeitbar; der Projekt-Spielraum kann noch nicht berechnet werden.')}</p>}
                      <FieldGroup className="grid gap-5 sm:grid-cols-2">
                        <MemoryLimitControl maximum={maximumMemory / 1024 ** 2} budget={memoryBudget} id="project-settings-memory" label={t('Memory', 'Arbeitsspeicher')} value={settings.memoryLimit}
                          onChange={(memoryLimit) => setSettings((current) => ({ ...current, memoryLimit }))}
                          error={settingsErrors.memoryLimit} disabled={saveSettings.isPending || project.status === 'deploying' || deletionFailed} />
                        <CpuLimitControl maximum={maximumCpu} budget={cpuBudget} id="project-settings-cpu" label={t('CPU limit', 'CPU-Limit')} value={settings.cpuLimit}
                          onChange={(cpuLimit) => setSettings((current) => ({ ...current, cpuLimit }))}
                          error={settingsErrors.cpuLimit} disabled={saveSettings.isPending || project.status === 'deploying' || deletionFailed} />
                      </FieldGroup>
                    </CardContent>
                    </section>
                  </div>}
                </div>
                <CardFooter className="flex-col items-stretch justify-between sm:flex-row sm:items-center">
                  <span className="text-sm leading-relaxed text-muted-foreground">
                    {settingsDirty && <Badge variant="secondary" className="mr-2">{t('Unsaved changes', 'Ungespeicherte Änderungen')}</Badge>}
                    {project.status === 'deploying'
                      ? t('Build settings are locked during a deployment.', 'Warte mit Änderungen, bis die Veröffentlichung abgeschlossen ist.')
                      : t('Saving keeps your live version online.', 'Beim Speichern bleibt die aktuelle Version online.')}
                  </span>
                  <Button
                    type="submit"
                    className="shrink-0"
                    loading={saveSettings.isPending}
                    disabled={!settingsDirty || !settingsValid || project.status === 'deploying' || deletionFailed}
                  >
                    {!saveSettings.isPending && <Save />} {t('Save project', 'Projekt speichern')}
                  </Button>
                </CardFooter>
              </Card>

              {saveSettings.isError && (
                <Alert variant="destructive"><AlertTriangle /><AlertTitle>{t('Project could not be saved', 'Projekt konnte nicht gespeichert werden')}</AlertTitle><AlertDescription>{saveSettings.error instanceof Error ? saveSettings.error.message : t('Please try again.', 'Bitte versuche es erneut.')}</AlertDescription></Alert>
              )}
            </form>

            <Card className="border-destructive/25">
              <CardHeader>
                <CardTitle>{deletionFailed ? t('Run cleanup again', 'Cleanup erneut ausführen') : t('Permanently delete project', 'Projekt dauerhaft löschen')}</CardTitle>
                <CardDescription className="max-w-3xl leading-relaxed">{deletionFailed
                  ? t('The project remains disconnected from public routing until all managed resources have been cleaned up safely.', 'Das Projekt bleibt vom öffentlichen Routing getrennt, bis alle verwalteten Ressourcen sicher bereinigt wurden.')
                  : t('Removes the application, deployments, logs, secrets, source data, and all DNS records managed by Shelter for this project.', 'Löscht die App mit allen Versionen, Protokollen, geheimen Werten und Quelldateien sowie alle von Shelter verwalteten DNS-Einträge des Projekts.')}</CardDescription>
                <CardAction className="hidden sm:block"><ShieldAlert className="size-4 text-destructive" aria-hidden="true" /></CardAction>
                {boundModel ? <p className="mt-3 text-sm text-muted-foreground">
                  {t('Disconnect the AI model before deleting this app.', 'Trenne das KI-Modell, bevor du diese App löschst.')}{" "}
                  <Link className="underline underline-offset-4" to={'/services/models/'+boundModel.id+'?tab=apps'}>{t('Manage connection','Verbindung verwalten')}</Link>
                </p> : <Button className="mt-3 w-fit" variant="danger" onClick={() => { deleteProject.reset(); setDeleteConfirmation(''); setDeleteOpen(true); }}>
                  <Trash2 /> {deletionFailed ? t('Retry cleanup…', 'Cleanup wiederholen …') : t('Delete project…', 'Projekt löschen …')}
                </Button>}
              </CardHeader>
            </Card>
          </motion.section>
        </TabsContent>
      </Tabs>

      <AlertDialog open={Boolean(domainToRemove)} onOpenChange={(open) => {
        if (!open && !removeDomain.isPending) {
          setDomainToRemove(undefined);
          removeDomain.reset();
        }
      }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogMedia className="bg-destructive/10 text-destructive"><Trash2 /></AlertDialogMedia>
            <AlertDialogTitle>{t('Remove domain?', 'Domain entfernen?')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('The route for', 'Die Route für')} <strong className="text-foreground [overflow-wrap:anywhere]">{domainToRemove?.hostname}</strong> {t('and the DNS record managed by Shelter will be removed. The project itself remains intact.', 'und der von Shelter verwaltete DNS-Eintrag werden entfernt. Das Projekt selbst bleibt bestehen.')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {removeDomain.isError && (
            <Alert variant="destructive">
              <AlertTriangle />
              <AlertTitle>{t('Domain could not be removed', 'Domain konnte nicht entfernt werden')}</AlertTitle>
              <AlertDescription>{removeDomain.error instanceof Error ? removeDomain.error.message : t('Please try again.', 'Bitte versuche es erneut.')}</AlertDescription>
            </Alert>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={removeDomain.isPending}>{t('Cancel', 'Abbrechen')}</AlertDialogCancel>
            <Button variant="danger" loading={removeDomain.isPending} disabled={removeDomain.isPending} onClick={() => domainToRemove && removeDomain.mutate(domainToRemove.id)}>
              {!removeDomain.isPending && <Trash2 />} {t('Remove domain', 'Domain entfernen')}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={environmentRemovalIndex !== undefined} onOpenChange={(open) => !open && setEnvironmentRemovalIndex(undefined)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogMedia className="bg-warning/15 text-warning"><KeyRound /></AlertDialogMedia>
            <AlertDialogTitle>{t('Remove existing secret?', 'Bestehendes Secret entfernen?')}</AlertDialogTitle>
            <AlertDialogDescription>
              <strong className="text-foreground [overflow-wrap:anywhere]">{environmentRemovalIndex !== undefined ? environment[environmentRemovalIndex]?.key : ''}</strong> {t('will be permanently removed from the project environment the next time you save. The running version changes only with the next deployment.', 'wird beim nächsten Speichern dauerhaft aus der Projektumgebung gelöscht. Die laufende Version ändert sich erst mit der nächsten Veröffentlichung.')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('Keep', 'Behalten')}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={saveEnvironment.isPending}
              onClick={() => {
                if (environmentRemovalIndex === undefined) return;
                setEnvironment((current) => current.filter((_, index) => index !== environmentRemovalIndex));
                setEnvironmentRemovalIndex(undefined);
                toast.info(t('Variable marked for removal', 'Variable zum Entfernen markiert'), { description: t('Save the environment to apply the change.', 'Speichere die Umgebung, um die Änderung zu übernehmen.') });
              }}
            >
              {t('Mark for removal', 'Zum Entfernen markieren')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={deleteOpen} onOpenChange={(open) => {
        if (deleteProject.isPending) return;
        setDeleteOpen(open);
        if (!open) {
          setDeleteConfirmation('');
          deleteProject.reset();
        }
      }}>
        <AlertDialogContent
          className="max-w-[calc(100vw-2rem)] sm:max-w-lg"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            window.requestAnimationFrame(() => deleteConfirmationRef.current?.focus());
          }}
        >
          <AlertDialogHeader>
            <AlertDialogMedia className="bg-destructive/10 text-destructive"><ShieldAlert /></AlertDialogMedia>
            <AlertDialogTitle>{deletionFailed ? t('Restart safe cleanup?', 'Sicheren Cleanup erneut starten?') : t('Permanently delete project?', 'Projekt endgültig löschen?')}</AlertDialogTitle>
            <AlertDialogDescription>
              {deletionFailed
                ? project.deletionError ?? t('Steps already cleaned up are skipped safely.', 'Bereits bereinigte Schritte werden sicher übersprungen.')
                : t('Application, domains, deployments, logs, source data, and secrets will be removed permanently.', 'Die App, Domains, Versionen, Protokolle, Quelldateien und geheimen Werte werden dauerhaft gelöscht.')}
            </AlertDialogDescription>
          </AlertDialogHeader>

          <div className="grid gap-2">
            <Label htmlFor="delete-project-confirmation" className="max-w-full [overflow-wrap:anywhere]">{t('Enter', 'Gib zur Bestätigung')} <strong>“{project.name}”</strong> {t('to confirm', 'ein')}</Label>
            <Input
              ref={deleteConfirmationRef}
              id="delete-project-confirmation"
              value={deleteConfirmation}
              onChange={(event) => setDeleteConfirmation(event.target.value)}
              autoComplete="off"
              spellCheck={false}
              disabled={deleteProject.isPending}
              aria-invalid={deleteConfirmation.length > 0 && deleteConfirmation !== project.name || undefined}
            />
          </div>

          {deleteProject.isError && (
            <Alert variant="destructive"><AlertTriangle /><AlertTitle>{t('Deletion failed', 'Löschung fehlgeschlagen')}</AlertTitle><AlertDescription>{deleteProject.error instanceof Error ? deleteProject.error.message : t('The project could not be deleted.', 'Das Projekt konnte nicht gelöscht werden.')}</AlertDescription></Alert>
          )}

          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleteProject.isPending}>{t('Cancel', 'Abbrechen')}</AlertDialogCancel>
            <Button
              variant="danger"
              loading={deleteProject.isPending}
              disabled={deleteConfirmation !== project.name}
              onClick={() => deleteProject.mutate(deleteConfirmation)}
            >
              {!deleteProject.isPending && <Trash2 />} {t('Delete permanently', 'Endgültig löschen')}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
