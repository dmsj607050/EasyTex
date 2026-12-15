import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import type {
  Document,
  Experiment,
  Figure,
  PaperTable,
  Project,
  ProjectFileAsset,
  Reference,
  ReviewComment,
  RevisionLogEntry,
  Submission,
  SubmissionEvent,
  Task,
  Term,
  Venue,
} from '@/types';
import {
  seedDocuments,
  seedExperiments,
  seedFigures,
  seedProjects,
  seedReferences,
  seedReviewComments,
  seedSubmissions,
  seedTables,
  seedTasks,
  seedTerms,
  seedVenues,
} from '@/data/seed';

interface ProjectData {
  projects: Project[];
  documents: Document[];
  figures: Figure[];
  tables: PaperTable[];
  references: Reference[];
  terms: Term[];
  experiments: Experiment[];
  tasks: Task[];
  submissions: Submission[];
  reviewComments: ReviewComment[];
  venues: Venue[];
  /** Binary project files (images/PDF) mirrored from the filesystem; metadata only. */
  fileAssets: ProjectFileAsset[];
}

interface ProjectActions {
  updateProject: (id: string, patch: Partial<Project>) => void;
  addProject: (project: Project) => void;
  deleteProject: (id: string) => void;

  addDocument: (doc: Document) => void;
  updateDocument: (id: string, patch: Partial<Document>) => void;
  deleteDocument: (id: string) => void;

  addFigure: (figure: Figure) => void;
  updateFigure: (id: string, patch: Partial<Figure>) => void;
  deleteFigure: (id: string) => void;

  addTable: (table: PaperTable) => void;
  updateTable: (id: string, patch: Partial<PaperTable>) => void;
  deleteTable: (id: string) => void;

  addReference: (ref: Reference) => void;
  updateReference: (id: string, patch: Partial<Reference>) => void;
  deleteReference: (id: string) => void;

  addTerm: (term: Term) => void;
  updateTerm: (id: string, patch: Partial<Term>) => void;
  deleteTerm: (id: string) => void;

  addExperiment: (exp: Experiment) => void;
  updateExperiment: (id: string, patch: Partial<Experiment>) => void;
  deleteExperiment: (id: string) => void;

  addTask: (task: Task) => void;
  updateTask: (id: string, patch: Partial<Task>) => void;
  deleteTask: (id: string) => void;
  toggleTask: (id: string) => void;

  addSubmission: (submission: Submission) => void;
  updateSubmission: (id: string, patch: Partial<Submission>) => void;
  deleteSubmission: (id: string) => void;
  addSubmissionEvent: (submissionId: string, event: SubmissionEvent) => void;
  addRevisionLog: (submissionId: string, entry: RevisionLogEntry) => void;

  addReviewComment: (comment: ReviewComment) => void;
  updateReviewComment: (id: string, patch: Partial<ReviewComment>) => void;
  deleteReviewComment: (id: string) => void;

  updateVenue: (id: string, patch: Partial<Venue>) => void;
  toggleVenueFavorite: (id: string) => void;

  setFileAssets: (projectId: string, assets: ProjectFileAsset[]) => void;
  addFileAsset: (asset: ProjectFileAsset) => void;
  deleteFileAsset: (projectId: string, path: string) => void;

  resetDemo: () => void;
}

export type ProjectStore = ProjectData & ProjectActions;

function initialProjectData(): ProjectData {
  return {
    projects: seedProjects,
    documents: seedDocuments,
    figures: seedFigures,
    tables: seedTables,
    references: seedReferences,
    terms: seedTerms,
    experiments: seedExperiments,
    tasks: seedTasks,
    submissions: seedSubmissions,
    reviewComments: seedReviewComments,
    venues: seedVenues,
    fileAssets: [],
  };
}

function stamp<T extends { updatedAt?: string }>(patch: Partial<T>): Partial<T> {
  return { ...patch, updatedAt: patch.updatedAt ?? new Date().toISOString() };
}

export const useProjectStore = create<ProjectStore>()(
  persist(
    (set) => ({
      ...initialProjectData(),

      updateProject: (id, patch) =>
        set((state) => ({
          projects: state.projects.map((p) =>
            p.id === id ? { ...p, ...patch, updatedAt: patch.updatedAt ?? new Date().toISOString() } : p,
          ),
        })),
      addProject: (project) => set((state) => ({ projects: [project, ...state.projects] })),
      deleteProject: (id) =>
        set((state) => ({
          projects: state.projects.filter((p) => p.id !== id),
          documents: state.documents.filter((d) => d.projectId !== id),
          figures: state.figures.filter((f) => f.projectId !== id),
          tables: state.tables.filter((t) => t.projectId !== id),
          references: state.references.filter((r) => r.projectId !== id),
          terms: state.terms.filter((t) => t.projectId !== id),
          experiments: state.experiments.filter((e) => e.projectId !== id),
          tasks: state.tasks.filter((t) => t.projectId !== id),
          submissions: state.submissions.filter((s) => s.projectId !== id),
          reviewComments: state.reviewComments.filter((c) => c.projectId !== id),
          fileAssets: state.fileAssets.filter((a) => a.projectId !== id),
        })),

      addDocument: (doc) => set((state) => ({ documents: [...state.documents, doc] })),
      updateDocument: (id, patch) =>
        set((state) => ({
          documents: state.documents.map((d) => (d.id === id ? { ...d, ...stamp(patch) } : d)),
        })),
      deleteDocument: (id) =>
        set((state) => ({ documents: state.documents.filter((d) => d.id !== id) })),

      addFigure: (figure) => set((state) => ({ figures: [...state.figures, figure] })),
      updateFigure: (id, patch) =>
        set((state) => ({ figures: state.figures.map((f) => (f.id === id ? { ...f, ...stamp(patch) } : f)) })),
      deleteFigure: (id) => set((state) => ({ figures: state.figures.filter((f) => f.id !== id) })),

      addTable: (table) => set((state) => ({ tables: [...state.tables, table] })),
      updateTable: (id, patch) =>
        set((state) => ({ tables: state.tables.map((t) => (t.id === id ? { ...t, ...stamp(patch) } : t)) })),
      deleteTable: (id) => set((state) => ({ tables: state.tables.filter((t) => t.id !== id) })),

      addReference: (ref) => set((state) => ({ references: [ref, ...state.references] })),
      updateReference: (id, patch) =>
        set((state) => ({ references: state.references.map((r) => (r.id === id ? { ...r, ...patch } : r)) })),
      deleteReference: (id) =>
        set((state) => ({ references: state.references.filter((r) => r.id !== id) })),

      addTerm: (term) => set((state) => ({ terms: [term, ...state.terms] })),
      updateTerm: (id, patch) =>
        set((state) => ({ terms: state.terms.map((t) => (t.id === id ? { ...t, ...patch, updatedAt: patch.updatedAt ?? new Date().toISOString() } : t)) })),
      deleteTerm: (id) => set((state) => ({ terms: state.terms.filter((t) => t.id !== id) })),

      addExperiment: (exp) => set((state) => ({ experiments: [exp, ...state.experiments] })),
      updateExperiment: (id, patch) =>
        set((state) => ({ experiments: state.experiments.map((e) => (e.id === id ? { ...e, ...stamp(patch) } : e)) })),
      deleteExperiment: (id) => set((state) => ({ experiments: state.experiments.filter((e) => e.id !== id) })),

      addTask: (task) => set((state) => ({ tasks: [task, ...state.tasks] })),
      updateTask: (id, patch) =>
        set((state) => ({ tasks: state.tasks.map((t) => (t.id === id ? { ...t, ...patch } : t)) })),
      deleteTask: (id) => set((state) => ({ tasks: state.tasks.filter((t) => t.id !== id) })),
      toggleTask: (id) =>
        set((state) => ({
          tasks: state.tasks.map((t) => {
            if (t.id !== id) return t;
            const done = t.status === 'done';
            return { ...t, status: done ? 'todo' : 'done', completedAt: done ? undefined : new Date().toISOString() };
          }),
        })),

      addSubmission: (submission) => set((state) => ({ submissions: [submission, ...state.submissions] })),
      updateSubmission: (id, patch) =>
        set((state) => ({ submissions: state.submissions.map((s) => (s.id === id ? { ...s, ...patch } : s)) })),
      deleteSubmission: (id) =>
        set((state) => ({
          submissions: state.submissions.filter((s) => s.id !== id),
          reviewComments: state.reviewComments.filter((c) => c.submissionId !== id),
        })),
      addSubmissionEvent: (submissionId, event) =>
        set((state) => ({
          submissions: state.submissions.map((s) => (s.id === submissionId ? { ...s, history: [...s.history, event] } : s)),
        })),
      addRevisionLog: (submissionId, entry) =>
        set((state) => ({
          submissions: state.submissions.map((s) =>
            s.id === submissionId ? { ...s, revisionLog: [entry, ...(s.revisionLog ?? [])] } : s,
          ),
        })),

      addReviewComment: (comment) => set((state) => ({ reviewComments: [...state.reviewComments, comment] })),
      updateReviewComment: (id, patch) =>
        set((state) => ({ reviewComments: state.reviewComments.map((c) => (c.id === id ? { ...c, ...patch } : c)) })),
      deleteReviewComment: (id) =>
        set((state) => ({ reviewComments: state.reviewComments.filter((c) => c.id !== id) })),

      updateVenue: (id, patch) =>
        set((state) => ({ venues: state.venues.map((v) => (v.id === id ? { ...v, ...patch } : v)) })),
      toggleVenueFavorite: (id) =>
        set((state) => ({ venues: state.venues.map((v) => (v.id === id ? { ...v, favorite: !v.favorite } : v)) })),

      setFileAssets: (projectId, assets) =>
        set((state) => ({
          fileAssets: [...state.fileAssets.filter((asset) => asset.projectId !== projectId), ...assets],
        })),
      addFileAsset: (asset) =>
        set((state) => ({
          fileAssets: [...state.fileAssets.filter((item) => !(item.projectId === asset.projectId && item.path === asset.path)), asset],
        })),
      deleteFileAsset: (projectId, filePath) =>
        set((state) => ({
          fileAssets: state.fileAssets.filter((item) => !(item.projectId === projectId && item.path === filePath)),
        })),

      resetDemo: () => set(initialProjectData()),
    }),
    {
      name: 'eastex.project.v1',
      version: 1,
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({
        projects: state.projects,
        documents: state.documents,
        figures: state.figures,
        tables: state.tables,
        references: state.references,
        terms: state.terms,
        experiments: state.experiments,
        tasks: state.tasks,
        submissions: state.submissions,
        reviewComments: state.reviewComments,
        venues: state.venues,
        fileAssets: state.fileAssets,
      }),
      merge: (persistedState, currentState) => {
        const persisted = (persistedState ?? {}) as Partial<ProjectData>;
        if (!persisted.projects?.length) return currentState;
        return {
          ...currentState,
          ...persisted,
          projects: persisted.projects,
          documents: persisted.documents ?? currentState.documents,
          figures: persisted.figures ?? currentState.figures,
          tables: persisted.tables ?? currentState.tables,
          references: persisted.references ?? currentState.references,
          terms: persisted.terms ?? currentState.terms,
          experiments: persisted.experiments ?? currentState.experiments,
          tasks: persisted.tasks ?? currentState.tasks,
          submissions: persisted.submissions ?? currentState.submissions,
          reviewComments: persisted.reviewComments ?? currentState.reviewComments,
          venues: persisted.venues?.length ? persisted.venues : currentState.venues,
          fileAssets: persisted.fileAssets ?? currentState.fileAssets ?? [],
        };
      },
    },
  ),
);
