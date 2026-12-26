import { act, fireEvent, render, screen } from '@testing-library/react';
import { Chess } from 'chess.js';
import { createGame, type RoomSnapshot } from '@relay-chess/game';
import GameScreen from '@/components/game/GameScreen';
import { ChessGameProvider } from '@/contexts/ChessGame';
import { request, useSocket } from '@/lib/socket';

jest.mock('@/lib/socket', () => ({
  useSocket: jest.fn(),
  request: jest.fn(),
  fromServerTimer: () => '0,0',
}));
jest.mock('@/hooks/useMediaQuery', () => ({ useMediaQuery: () => true }));
jest.mock('@/utils/notifications', () => ({ notifyMove: async () => {} }));
jest.mock('react-chessboard', () => ({
  Chessboard: ({ options }: { options: {
    position: string;
    onPieceDrop: (move: { sourceSquare: string; targetSquare: string }) => boolean;
  } }) => (
    <button data-testid="position" onClick={() => options.onPieceDrop({ sourceSquare: 'e7', targetSquare: 'e5' })}>
      {options.position}
    </button>
  ),
}));

it('renders the actual position only on turn and clears it until reconnect finishes', async () => {
  const start = createGame({
    id: 'room',
    teams: { w: [{ id: 'a', name: 'Alice' }], b: [{ id: 'b', name: 'Bob' }] },
  });
  const fen = new Chess().move('e4').after;
  const room: RoomSnapshot = {
    id: start.id, isPrivate: true, hiddenBoard: true, watchable: false, spectatorsMuted: false,
    createdAt: 0, spectators: [], spectatorCount: 0, chat: [], deadlines: {}, rematchRoomId: null,
    serverNow: Date.now(), v: 1, game: { ...start, hiddenPly: 0, fen: '' },
  };
  const socket = { on: jest.fn(), off: jest.fn(), emit: jest.fn() };
  const connection = { socket, connected: true, user: { _id: 'b', username: 'Bob' } };
  (useSocket as jest.Mock).mockReturnValue(connection);
  (request as jest.Mock).mockResolvedValueOnce({ ok: true, room });
  const page = () => <ChessGameProvider roomId={start.id}><GameScreen /></ChessGameProvider>;
  const { rerender } = render(page());
  await screen.findByText('Board hidden');
  expect(screen.queryByTestId('position')).toBeNull();
  expect((screen.getByLabelText(/Hide board between turns/) as HTMLInputElement).checked).toBe(true);
  expect(screen.getByLabelText('Message the room')).toBeTruthy();
  const patch = socket.on.mock.calls.find(([name]) => name === 'room:patch')![1];
  const { moves: _moves, ...state } = start;
  act(() => patch({ id: start.id, v: 2, serverNow: Date.now(), moveCount: 0,
    game: { ...state, status: 'playing', hiddenPly: 1, fen } }));
  expect(screen.getByTestId('position').textContent).toBe(fen);
  expect(screen.queryByLabelText('Message the room')).toBeNull();
  expect(screen.getByText('Room chat is paused until the game ends.')).toBeTruthy();
  expect(screen.getByText('Moves revealed after the game.')).toBeTruthy();
  // No board while the server validates our move. A rejection restores our turn.
  let rejectMove!: () => void;
  (request as jest.Mock).mockReturnValueOnce(new Promise((resolve) => {
    rejectMove = () => resolve({ ok: false, error: 'timeout' });
  }));
  fireEvent.click(screen.getByTestId('position'));
  expect(screen.queryByTestId('position')).toBeNull();
  await act(async () => rejectMove());
  expect(screen.getByTestId('position').textContent).toBe(fen);
  (useSocket as jest.Mock).mockReturnValue({ ...connection, connected: false });
  rerender(page());
  expect(screen.queryByTestId('position')).toBeNull();
  expect(screen.getByText('Connecting…')).toBeTruthy();
});
