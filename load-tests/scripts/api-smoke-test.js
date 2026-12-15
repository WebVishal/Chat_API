import http from 'k6/http';
import { check } from 'k6';
import { SharedArray } from 'k6/data';

const BASE_URL = (__ENV.BASE_URL || 'http://localhost:5000').replace(/\/+$/, '');
const RUN_ID = __ENV.TEST_RUN_ID || `smoke-${Date.now()}`;

const usersFile = new SharedArray('users', () => [JSON.parse(open('../data/users.json'))]);
const chatsFile = new SharedArray('chats', () => [JSON.parse(open('../data/chats.json'))]);

export const options = {
  vus: 1,
  iterations: 1,
  thresholds: {
    checks: ['rate==1.0'],
  },
};

function postJson(path, body) {
  return http.post(`${BASE_URL}${path}`, JSON.stringify(body), {
    headers: { 'Content-Type': 'application/json' },
    timeout: '15s',
  });
}

export default function () {
  const users = usersFile[0];
  const chats = chatsFile[0];
  const sampleChat = chats.chats[0];
  const outsider = users.regularUsers[1];
  const fakeUuid = '99999999-9999-4999-8999-999999999999';

  // 1. POST /chat/create - existing chat idempotency + negative cases
  const existingChatRes = postJson('/chat/create', {
    userAId: sampleChat.regularUserId,
    userBId: sampleChat.centralUserId,
  });
  check(existingChatRes, {
    'chat/create returns 200 for existing chat': (r) => r.status === 200 && r.json('data.isNew') === false,
  });

  const selfChatRes = postJson('/chat/create', {
    userAId: sampleChat.regularUserId,
    userBId: sampleChat.regularUserId,
  });
  check(selfChatRes, { 'chat/create rejects self-chat (400)': (r) => r.status === 400 });

  const invalidUuidRes = postJson('/chat/create', { userAId: 'bad-uuid', userBId: sampleChat.centralUserId });
  check(invalidUuidRes, { 'chat/create rejects invalid UUID (400)': (r) => r.status === 400 });

  const missingUserRes = postJson('/chat/create', { userAId: sampleChat.regularUserId, userBId: fakeUuid });
  check(missingUserRes, { 'chat/create rejects missing user (404)': (r) => r.status === 404 });

  // 2. POST /chat/:chatId/message/send - valid + negative cases
  const send1 = postJson(`/chat/${sampleChat.chatId}/message/send`, {
    senderId: sampleChat.regularUserId,
    text: `Smoke message 1 [run:${RUN_ID}][mid:smoke-1-${Date.now()}][ts:${Date.now()}]`,
  });
  check(send1, { 'message/send valid returns 201': (r) => r.status === 201 && !!r.json('data.messageId') });
  const msg1Id = send1.json('data.messageId');

  const send2 = postJson(`/chat/${sampleChat.chatId}/message/send`, {
    senderId: sampleChat.centralUserId,
    text: `Smoke reply 2 [run:${RUN_ID}][mid:smoke-2-${Date.now()}][ts:${Date.now()}]`,
  });
  check(send2, { 'message/send reply returns 201': (r) => r.status === 201 && !!r.json('data.messageId') });
  const msg2Id = send2.json('data.messageId');

  const emptyMsgRes = postJson(`/chat/${sampleChat.chatId}/message/send`, {
    senderId: sampleChat.regularUserId,
    text: '   ',
  });
  check(emptyMsgRes, { 'message/send rejects empty message (400)': (r) => r.status === 400 });

  const oversizedMsgRes = postJson(`/chat/${sampleChat.chatId}/message/send`, {
    senderId: sampleChat.regularUserId,
    text: 'x'.repeat(4001),
  });
  check(oversizedMsgRes, { 'message/send rejects oversized message (400)': (r) => r.status === 400 });

  const nonMemberSendRes = postJson(`/chat/${sampleChat.chatId}/message/send`, {
    senderId: outsider.id,
    text: 'Unauthorized message',
  });
  check(nonMemberSendRes, { 'message/send rejects non-member (403)': (r) => r.status === 403 });

  const missingChatSendRes = postJson(`/chat/${fakeUuid}/message/send`, {
    senderId: sampleChat.regularUserId,
    text: 'Missing chat',
  });
  check(missingChatSendRes, { 'message/send rejects missing chat (404)': (r) => r.status === 404 });

  // 3. GET /chat/:chatId/messages
  const getMsgsRes = http.get(
    `${BASE_URL}/chat/${sampleChat.chatId}/messages?userId=${sampleChat.regularUserId}&limit=50`,
  );
  check(getMsgsRes, {
    'messages get returns 200 with pagination': (r) =>
      r.status === 200 && Array.isArray(r.json('data.messages')) && r.json('data.pagination.limit') === 50,
  });

  const nonMemberGetRes = http.get(
    `${BASE_URL}/chat/${sampleChat.chatId}/messages?userId=${outsider.id}&limit=10`,
  );
  check(nonMemberGetRes, { 'messages get rejects non-member (403)': (r) => r.status === 403 });

  // 4. POST /chat/:chatId/message/:messageId/read
  const readOkRes = postJson(`/chat/${sampleChat.chatId}/message/${msg1Id}/read`, {
    userId: sampleChat.centralUserId,
  });
  check(readOkRes, { 'message/read valid returns 200': (r) => r.status === 200 });

  const selfReadRes = postJson(`/chat/${sampleChat.chatId}/message/${msg1Id}/read`, {
    userId: sampleChat.regularUserId,
  });
  check(selfReadRes, { 'message/read rejects self-read (400)': (r) => r.status === 400 });

  const missingMsgReadRes = postJson(`/chat/${sampleChat.chatId}/message/nonexistent-msg/read`, {
    userId: sampleChat.centralUserId,
  });
  check(missingMsgReadRes, { 'message/read rejects invalid messageId (404)': (r) => r.status === 404 });

  // 5. POST /chat/:chatId/lastseen
  const ls2Res = postJson(`/chat/${sampleChat.chatId}/lastseen`, {
    userId: sampleChat.regularUserId,
    messageId: msg2Id,
  });
  check(ls2Res, { 'lastseen forward update returns 200': (r) => r.status === 200 });

  const lsBackwardsRes = postJson(`/chat/${sampleChat.chatId}/lastseen`, {
    userId: sampleChat.regularUserId,
    messageId: msg1Id,
  });
  check(lsBackwardsRes, { 'lastseen rejects moving backwards (400)': (r) => r.status === 400 });

  // 6. GET /user/:userId/chats
  const userChatsRes = http.get(`${BASE_URL}/user/${sampleChat.centralUserId}/chats`);
  check(userChatsRes, {
    'user/chats returns 99 conversations for central user': (r) =>
      r.status === 200 && Array.isArray(r.json('data')) && r.json('data').length >= 99,
  });

  const missingUserChatsRes = http.get(`${BASE_URL}/user/${fakeUuid}/chats`);
  check(missingUserChatsRes, { 'user/chats rejects missing user (404)': (r) => r.status === 404 });
}
