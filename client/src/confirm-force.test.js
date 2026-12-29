import { sendWithConfirm } from './confirm-force';

const held = () => Object.assign(new Error('Duplicate day'), { requiresForce: true });

describe('sendWithConfirm', () => {
  it('sends once when the server accepts it', async () => {
    const send = jest.fn().mockResolvedValue({ ok: true });
    const confirm = jest.fn();
    expect(await sendWithConfirm(send, 'Approve anyway?', confirm)).toEqual({ ok: true });
    expect(send.mock.calls).toEqual([[false]]);
    expect(confirm).not.toHaveBeenCalled();
  });

  it('shows the message and sends again with force after a yes', async () => {
    const send = jest.fn().mockRejectedValueOnce(held()).mockResolvedValueOnce({ ok: true });
    const confirm = jest.fn(() => true);
    expect(await sendWithConfirm(send, 'Approve anyway?', confirm)).toEqual({ ok: true });
    expect(confirm).toHaveBeenCalledWith('WARNING: Duplicate day\n\nApprove anyway?');
    expect(send.mock.calls).toEqual([[false], [true]]);
  });

  it('returns null and does not resend after a no', async () => {
    const send = jest.fn().mockRejectedValue(held());
    expect(await sendWithConfirm(send, 'Approve anyway?', () => false)).toBeNull();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('passes other errors through without asking', async () => {
    const confirm = jest.fn();
    await expect(sendWithConfirm(jest.fn().mockRejectedValue(new Error('Not found')), 'x', confirm)).rejects.toThrow('Not found');
    expect(confirm).not.toHaveBeenCalled();
  });
});
