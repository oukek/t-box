import type { DatabaseSchema } from '@t-box/server-foundation/persistence/schema'

export const whiteboardSchema: DatabaseSchema = {
  id: 'whiteboard',
  tables: [],
  extensions: [
    {
      id: '2026-12-20.whiteboard',
      tables: [
        'CREATE TABLE whiteboard_owners (subject char(64) PRIMARY KEY,generation int NOT NULL,active boolean NOT NULL,releaseId varchar(80) NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci',
        'CREATE TABLE whiteboard_documents (subject char(64) NOT NULL,id char(36) NOT NULL,revision int NOT NULL,title varchar(80) NOT NULL,updated varchar(24) NOT NULL,pinned boolean NOT NULL,deleted boolean NOT NULL,count int NOT NULL,searchable text NOT NULL,PRIMARY KEY(subject,id),KEY by_updated(subject,updated,id),KEY by_status(subject,deleted,updated)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci',
        'CREATE TABLE whiteboard_versions (subject char(64) NOT NULL,id char(36) NOT NULL,revision int NOT NULL,updated varchar(24) NOT NULL,label varchar(60) NOT NULL,board json NOT NULL,PRIMARY KEY(subject,id,revision)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci',
        'CREATE TABLE whiteboard_assets (subject char(64) NOT NULL,hash char(64) NOT NULL,mime varchar(16) NOT NULL,data mediumblob NOT NULL,PRIMARY KEY(subject,hash)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci',
        'CREATE TABLE whiteboard_receipts (subject char(64) NOT NULL,`key` char(64) NOT NULL,hash char(64) NOT NULL,response json NOT NULL,PRIMARY KEY(subject,`key`)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci',
      ],
    },
  ],
}
