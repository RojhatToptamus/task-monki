import {
  Check,
  ClipboardCheck,
  Copy,
  FileText,
  Folder,
  MoreHorizontal,
  PanelRight,
  Pin,
  Reply,
  X
} from 'lucide-react';
import { UiLucideIcon } from './UiIcons';

export function DiscoursePinIcon() {
  return <UiLucideIcon component={Pin} size={13} />;
}

export function DiscourseTaskIcon() {
  return <UiLucideIcon component={ClipboardCheck} size={13} />;
}

export function DiscourseRepositoryIcon() {
  return <UiLucideIcon component={Folder} size={13} />;
}

export function DiscoursePanelRightIcon() {
  return <UiLucideIcon component={PanelRight} />;
}

export function DiscourseContextPreviewIcon() {
  return <UiLucideIcon component={FileText} />;
}

export function DiscourseReplyIcon() {
  return <UiLucideIcon component={Reply} />;
}

export function DiscourseCopyIcon() {
  return <UiLucideIcon component={Copy} />;
}

export function DiscourseCheckIcon() {
  return <UiLucideIcon component={Check} size={13} />;
}

export function DiscourseMoreIcon() {
  return <UiLucideIcon component={MoreHorizontal} />;
}

export function DiscourseCloseIcon() {
  return <UiLucideIcon component={X} size={16} />;
}
