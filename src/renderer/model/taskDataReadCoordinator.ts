import type { BoardSnapshot } from '../../shared/contracts';

export interface TaskDataReadCoordinator {
  refreshBoard(): Promise<void>;
}

/**
 * The board, read so that an older read never replaces a newer one. The open task's page reads
 * its own task (`useHostTask`).
 */
export function createTaskDataReadCoordinator(input: {
  readBoard(): Promise<BoardSnapshot>;
  applyBoard(snapshot: BoardSnapshot): void;
  reportBoardError(error: unknown): void;
}): TaskDataReadCoordinator {
  let boardGeneration = 0;

  const refreshBoard = async () => {
    const generation = ++boardGeneration;
    try {
      const snapshot = await input.readBoard();
      if (generation === boardGeneration) input.applyBoard(snapshot);
    } catch (error) {
      if (generation === boardGeneration) input.reportBoardError(error);
    }
  };

  return { refreshBoard };
}
