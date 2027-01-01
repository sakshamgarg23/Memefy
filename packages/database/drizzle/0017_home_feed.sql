CREATE TABLE post_impressions (
  account uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  post varchar(96) NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  viewed_at bigint NOT NULL,
  PRIMARY KEY (account, post)
);
--> statement-breakpoint
CREATE INDEX post_impressions_account_viewed ON post_impressions (account, viewed_at, post);
--> statement-breakpoint
CREATE INDEX post_impressions_post ON post_impressions (post);
--> statement-breakpoint
CREATE INDEX votes_positive_visitor ON votes (visitor, post) WHERE value = 1;
