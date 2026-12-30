import type { ReactNode } from 'react';
import { Card } from '../parts/Card';
import { List } from '../parts/List';
import { RowsSkeleton, Skeleton } from '../parts/Skeleton';
import type { TextTone } from '../parts/Text';

/** What a person sets is a thing that they handle: the rows of one group lie on one raised card (DESIGN.md §10). */
export const SettingsList = ({ label, children }: { label?: string; children: ReactNode }) => <Card><List {...(label ? { label } : {})}>{children}</List></Card>;

/** The rows of a list while it is read for the first time. */
export const SettingsSkeleton = () => <Skeleton><Card reading><RowsSkeleton lines={2} /></Card></Skeleton>;

/** The ink of what a row says about its setting. */
export const settingTone = (tone: 'waiting' | 'blocked' | undefined): TextTone => (tone === 'blocked' ? 'failed' : tone ?? 'quiet');
