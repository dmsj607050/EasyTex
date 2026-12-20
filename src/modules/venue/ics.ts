import type { Submission, Venue } from '@/types';

function escapeText(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

function formatUtc(value: string): string | null {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function eventDate(value: string | undefined): { dt: string; allDay: boolean } | null {
  if (!value) return null;
  const instant = formatUtc(value);
  if (instant) return { dt: instant, allDay: false };
  const dateOnly = value.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!dateOnly) return null;
  return { dt: `${dateOnly[1]}${dateOnly[2]}${dateOnly[3]}`, allDay: true };
}

export function buildSubmissionIcs(
  projectName: string,
  submissions: Submission[],
  venues: Venue[],
  now = new Date(),
): string {
  const venueMap = new Map(venues.map((venue) => [venue.id, venue]));
  const stamp = formatUtc(now.toISOString()) ?? '';
  const events = submissions.flatMap((submission) => {
    const venue = venueMap.get(submission.venueId);
    const deadline = eventDate(venue?.submissionDeadline ?? submission.decisionDue);
    if (!deadline) return [];
    const uid = `${submission.id}@eastex.local`;
    const lines = [
      'BEGIN:VEVENT',
      `UID:${escapeText(uid)}`,
      `DTSTAMP:${stamp}`,
      deadline.allDay ? `DTSTART;VALUE=DATE:${deadline.dt}` : `DTSTART:${deadline.dt}`,
      `SUMMARY:${escapeText(`${venue?.shortName || submission.venueShort || submission.venueName} 投稿截止`)}`,
      `DESCRIPTION:${escapeText(`EasyTex 项目：${projectName}\\n状态：${submission.status}\\n来源：${venue?.source || '项目记录'}\\n请在会议官网核验截止日期。`)}`,
      venue?.website ? `URL:${venue.website}` : '',
      'END:VEVENT',
    ].filter(Boolean);
    return [lines.join('\r\n')];
  });
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//EasyTex//Academic Workspace//CN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    ...events,
    'END:VCALENDAR',
    '',
  ].join('\r\n');
}
