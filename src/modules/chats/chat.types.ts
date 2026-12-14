export type ChatType = 'direct' | 'group';

export interface ChatRecord {
  id: string;
  type: ChatType;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateDirectChatInput {
  userAId: string;
  userBId: string;
}

export interface CreateDirectChatResult {
  chatId: string;
  isNew: boolean;
}

export interface ChatMembershipStatus {
  chatExists: boolean;
  isMember: boolean;
}

export interface UserChatSummary {
  chatId: string;
  type: ChatType;
  memberIds: string[];
  createdAt: string;
  updatedAt: string;
}
